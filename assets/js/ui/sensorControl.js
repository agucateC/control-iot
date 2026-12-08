import { CONFIG } from '../config.js';
import { SensorManager } from '../sensors/sensorManager.js';
import { DEFAULT_ORIENTATION, toAxes, smooth, relative, calibrateOrientation, interpretOrientation, isValidOrientation } from '../sensors/orientationEngine.js';
import { DEFAULT_SHAKE, initialShake, stepShake, verticalAccel, updateGravity, gravityValid } from '../sensors/shakeEngine.js';
import { SensorArbiter } from '../sensors/sensorArbiter.js';
import { humanize } from '../domain/catalog.js';

const S = CONFIG.SENSORS;
const OWNER = 'sensor';
const OT = { ...DEFAULT_ORIENTATION, ...S.ORIENTATION, SIGNS: { ...DEFAULT_ORIENTATION.SIGNS, ...S.ORIENTATION?.SIGNS } };
const ST = { ...DEFAULT_SHAKE, ...S.SHAKE };
const MODE_TEXT = { DESARMADO: 'Desarmado', LOCAL: 'Local (simulación)', ARMADO: 'Armado', ENVIANDO: 'Enviando…', ERROR: 'Error' };
const AXIS_TEXT = { pitch: { 1: 'Adelante', [-1]: 'Atrás' }, roll: { 1: 'Derecha', [-1]: 'Izquierda' }, yaw: { 1: 'Cabina ←', [-1]: 'Cabina →' } };
const fmt = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(d) : '—');

/**
 * Control por SENSORES del teléfono (5.2). Estados: DESARMADO → (calibrar) LOCAL → (armar) ARMADO ⇄ ENVIANDO; ERROR exige rearme.
 *  - Inclinar adelante/atrás = avanzar/retroceder; inclinar a los lados = girar orugas; girar en horizontal = cabina (si existe).
 *  - Sacudida vertical arriba/abajo = subir/bajar garra con pulso de 500 ms (luego DETENER).
 *  - Solo se envía con el botón «Mantener» presionado (hombre muerto); al soltarlo → DETENER y exige neutral.
 * Todo envío pasa por el CommandController (la misma tubería del joystick y de las señas). El evento WSS prueba el mensaje, no el movimiento físico.
 */
export class SensorControl {
  #btn; #cmd; #isWsOpen; #isApiUp; #getRds; #onOpen; #sensors; #catalog = null;
  #el = {}; #arbiter = new SensorArbiter({ timing: { STABLE_MS: S.STABLE_MS, LOSS_MS: S.LOSS_MS } });
  #mode = 'DESARMADO'; #open = false; #busy = false; #sim = false; #enable = false;
  #calib = null; #calibrating = null; #angle = null;
  #o = null; #oT = -Infinity; #m = null; #mT = -Infinity; #filtered = null; #rel = null; #prevAxis = null; #orient = null;
  #gravity = null; #shake = initialShake(); #shakeGesto = null; #av = null; #avSrc = null;
  #tick = null; #noDataTimer = null; #holding = null; #pulseTimer = null; #ccBusy = false; #ccOwner = null; #lastSendAt = 0; #selfStop = false;

  constructor({ button, root = document, commandController, isWsOpen = () => false, isApiUp = () => false, getRds = () => 'unverified',
    onOpen = () => {}, createSensors = (h) => new SensorManager(h) }) {
    this.#btn = button; this.#cmd = commandController; this.#isWsOpen = isWsOpen; this.#isApiUp = isApiUp; this.#getRds = getRds; this.#onOpen = onOpen;
    for (const id of ['panel', 'close', 'mode', 'hint', 'phone', 'bubble', 'needle', 'power', 'calib', 'arm', 'hold', 'stop', 'sound',
      'alpha', 'beta', 'gamma', 'ax', 'ay', 'az', 'av', 'src', 'sens', 'gesto', 'cmd', 'http', 'wss', 'links', 'keys', 'sim', 'sim-beta', 'sim-gamma', 'sim-alpha', 'sim-up', 'sim-down', 'log']) {
      this.#el[id] = root.getElementById(`sn-${id}`);
    }
    this.#sensors = createSensors({ onOrientation: (o) => this.#onOrientation(o), onMotion: (m) => this.#onMotion(m) });   // inyectable: las pruebas usan muestras sintéticas

    this.#btn.addEventListener('click', () => (this.#open ? this.close() : this.open()));
    this.#el.close.addEventListener('click', () => this.close());
    this.#el.power.addEventListener('click', () => (this.#sensors.running || this.#sim ? this.#powerOff('Sensores desactivados.') : this.#powerOn()));
    this.#el.calib.addEventListener('click', () => this.#startCalibration());
    this.#el.arm.addEventListener('click', () => (this.#armed ? this.#disarm('Envío deshabilitado: modo local.') : this.#arm()));
    this.#el.stop.addEventListener('click', () => this.#emergencyStop('botón DETENER'));
    this.#el.sound.addEventListener('click', () => this.#touchPulse('SONIDO'));
    this.#bindHold();
    this.#bindSim();
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.#open) this.close(); });   // pantalla oculta → apaga y suelta
    globalThis.screen?.orientation?.addEventListener?.('change', () => this.#onScreenChange());
    this.#cmd.on('lock', (l) => { this.#ccBusy = l.sending; this.#ccOwner = l.owner; this.#syncMode(); });
    this.#cmd.on('forceRelease', ({ owner }) => {
      if (owner !== OWNER || this.#selfStop) return;
      this.#clearMotion();
      if (this.#armed) { this.#setMode('LOCAL'); this.#log('DETENER externo: envío desarmado. Rearma para continuar.'); }
    });
    this.#cmd.on('action', (a) => this.#onAction(a));
  }

  get active() { return this.#open; }
  get #armed() { return this.#mode === 'ARMADO' || this.#mode === 'ENVIANDO'; }
  get #live() { return this.#sensors.running || this.#sim; }

  // ---------- ciclo de vida ----------
  open() {
    if (this.#open || this.#busy) return;
    this.#onOpen();                                                   // fuente exclusiva: cierra las señas
    this.#open = true; this.#btn.dataset.state = 'listening'; this.#btn.setAttribute('aria-pressed', 'true');
    this.#el.panel.hidden = false; this.#setMode('DESARMADO'); this.#renderKeys(); this.#links();
    const s = this.#sensors.support();
    this.#hint(!s.secure ? 'Abre la app con HTTPS para usar los sensores.' : s.orientation || s.motion
      ? 'Pulsa «Activar sensores». En computadora usa el simulador (solo local).' : 'Este navegador no tiene sensores: usa el simulador (solo local).');
    this.#tick = setInterval(() => this.#step(), S.TICK_MS);
  }

  /** Cierra el panel: retira listeners y suelta lo sostenido (DETENER solo si había un movimiento activo). */
  close() {
    if (!this.#open) return;
    this.#powerOff();
    this.#open = false; clearInterval(this.#tick); this.#tick = null;
    this.#btn.dataset.state = 'idle'; this.#btn.setAttribute('aria-pressed', 'false');
    this.#el.panel.hidden = true;
  }

  setBusy(busy) { this.#busy = busy; this.#btn.disabled = busy; if (busy) this.close(); }

  setCatalog(catalog) { this.#catalog = catalog; if (this.#open) this.#renderKeys(); }

  /** Cambios reales de WSS / API: con el envío armado, cualquier caída → ERROR, DETENER si REST sigue accesible y rearme manual. */
  onLinks() {
    if (!this.#open) return;
    this.#links();
    if (!this.#armed) return;
    if (!this.#isWsOpen()) this.#fail('WebSocket desconectado.');
    else if (!this.#isApiUp()) this.#fail('La API de AWS no responde.');
  }

  // ---------- sensores ----------
  async #powerOn() {
    this.#sens('loading', 'Pidiendo permiso…');
    try {
      const ok = await this.#sensors.start();
      this.#sim = false; this.#el.sim.open = false;
      this.#sens('on', ok.orientation && ok.motion ? 'Activos' : ok.orientation ? 'Solo orientación' : 'Solo movimiento');
      this.#el.power.textContent = 'Desactivar sensores'; this.#el.power.setAttribute('aria-pressed', 'true');
      this.#log(`Sensores activos (${[ok.orientation && 'orientación', ok.motion && 'movimiento'].filter(Boolean).join(' + ')}). Las lecturas no salen del teléfono.`, 'ok');
      this.#hint('Sujeta el teléfono en una postura cómoda y pulsa «Calibrar».');
      clearTimeout(this.#noDataTimer);
      this.#noDataTimer = setTimeout(() => {
        if (this.#sensors.running && !isValidOrientation(this.#o)) {
          this.#sens('off', 'Sin datos');
          this.#log('El navegador no entrega lecturas (¿computadora sin sensores?). Usa el simulador local.', 'error');
          this.#hint('Sin lecturas de sensores. Abre «Simulador de escritorio».');
        }
      }, 1500);
    } catch (e) {
      this.#sens('off', 'No disponible'); this.#log(e.message, 'error'); this.#hint(e.message);
    }
  }

  #powerOff(text) {
    clearTimeout(this.#noDataTimer);
    if (this.#sensors.running) this.#sensors.stop();
    const was = this.#live;
    this.#sim = false;
    this.#releaseAll('sensores apagados');
    this.#o = null; this.#m = null; this.#filtered = null; this.#rel = null; this.#gravity = null; this.#shake = initialShake(); this.#calibrating = null;
    this.#calib = null; this.#angle = null;                            // al reactivar se vuelve a calibrar
    this.#setMode('DESARMADO'); this.#sens('off', 'Apagados');
    this.#el.power.textContent = 'Activar sensores'; this.#el.power.setAttribute('aria-pressed', 'false');
    if (was && text) this.#log(text);
  }

  #onOrientation(o) {
    if (!this.#open) return;
    this.#o = o; this.#oT = o.t;
    if (this.#angle !== null && o.angle !== this.#angle) this.#onScreenChange();
    this.#angle = o.angle;
    if (isValidOrientation(o)) {
      this.#filtered = smooth(this.#filtered, toAxes(o), OT.FILTER_K);
      if (this.#calibrating) this.#calibrating.samples.push({ ...this.#filtered, t: o.t });
    }
  }

  #onMotion(m) {
    if (!this.#open) return;
    this.#m = m; this.#mT = m.t;
    let av, fuente;
    if (typeof m.simAv === 'number') { av = m.simAv; fuente = 'simulada'; }        // simulador: aceleración vertical ya calculada
    else {
      this.#gravity = updateGravity(this.#gravity, m.accelerationIncludingGravity, ST.GRAVITY_K);
      const fresh = isValidOrientation(this.#o) && m.t - this.#oT <= S.STALE_MS;
      ({ av, fuente } = verticalAccel(m, { orientation: fresh ? this.#o : null, gravity: this.#gravity, cfg: ST }));
    }
    this.#av = av; this.#avSrc = fuente;
    const r = stepShake(this.#shake, { av, t: m.t }, ST);
    this.#shake = r.state;
    if (r.gesto) this.#shakeGesto = r.gesto;                       // se consume en el siguiente #step
  }

  #onScreenChange() {
    if (!this.#calib) return;
    this.#calib = null; this.#releaseAll('pantalla girada');
    if (this.#armed || this.#mode === 'LOCAL') this.#setMode('DESARMADO');
    this.#log('La pantalla cambió de orientación: vuelve a calibrar.', 'error');
    this.#hint('Pantalla girada: calibra de nuevo.');
  }

  // ---------- cada 50 ms: interpretación, arbitraje y lecturas ----------
  #step() {
    if (!this.#open) return;
    const now = performance.now();
    // sin muestras de movimiento recientes la sacudida no puede seguir «en curso»: vuelve a reposo (el bloqueo sí se respeta)
    if (this.#shake.phase !== 'idle' && now - this.#mT > S.STALE_MS && !(this.#shake.phase === 'lock' && now < this.#shake.until)) this.#shake = initialShake();
    const valid = this.#live && isValidOrientation(this.#o) && now - this.#oT <= S.STALE_MS;
    if (this.#calibrating) this.#calibrationStep(now, valid);

    let orient = null;
    if (valid && this.#calib && this.#filtered) {
      this.#rel = relative(this.#filtered, this.#calib.neutral, OT.SIGNS);
      orient = interpretOrientation(this.#rel, { keys: this.#keys(), prev: this.#prevAxis, t: OT });
      this.#prevAxis = orient.tipo === 'comando' || orient.axis ? { axis: orient.axis, dir: orient.dir } : null;
    } else this.#rel = null;
    this.#orient = orient;
    this.#render(valid, orient);

    const gesto = this.#shakeGesto; this.#shakeGesto = null;
    if (!this.#calib || this.#calibrating || this.#mode === 'ERROR' || this.#mode === 'DESARMADO') return;
    if (this.#armed && !this.#enable) {                               // armado pero sin «Mantener»: no se mueve nada
      if (gesto) this.#log(`Sacudida ${gesto.toLowerCase()} ignorada: mantén presionado «Mantener».`);
      return;
    }
    const keys = this.#keys();
    const actions = this.#arbiter.update({ valid, orient, shakePhase: this.#shake.phase, shakeGesto: gesto,
      shakeKeys: { ARRIBA: keys.up, ABAJO: keys.down } }, now);
    for (const a of actions) this.#act(a);
  }

  /** Claves del catálogo que EXISTEN en este vehículo (las demás = null: no se inventan códigos). */
  #keys() {
    const k = S.KEYS, has = (key) => (this.#catalog?.has(key) ? key : null);
    return { forward: has(k.forward), back: has(k.back), left: has(k.left), right: has(k.right),
      cabinLeft: has(k.cabinLeft), cabinRight: has(k.cabinRight), up: has(k.up), down: has(k.down) };
  }

  // ---------- calibración ----------
  #startCalibration() {
    if (!this.#live) { this.#hint('Primero activa los sensores (o el simulador).'); return; }
    if (this.#armed) this.#disarm('Envío desarmado para calibrar.');
    this.#calibrating = { started: performance.now(), samples: [] };
    this.#hint('Calibrando: sostén el teléfono quieto en tu postura cómoda…');
    this.#log('Calibración iniciada.');
  }

  #calibrationStep(now, valid) {
    const c = this.#calibrating;
    if (!valid) { c.samples = []; if (now - c.started > 8000) this.#endCalibration(false, 'sin lecturas válidas'); return; }
    c.samples = c.samples.filter((s) => now - s.t <= S.CALIB_MS);
    if (now - c.started < S.CALIB_MS) return;
    const r = calibrateOrientation(c.samples, { maxSpreadDeg: S.CALIB_MAX_SPREAD_DEG, maxYawSpreadDeg: S.CALIB_MAX_YAW_SPREAD_DEG });
    if (r.ok) { this.#calib = { neutral: r.neutral, angle: this.#angle }; this.#endCalibration(true, r); return; }
    this.#hint(`Calibrando: ${r.motivo}…`);
    if (now - c.started > 8000) this.#endCalibration(false, r.motivo);
  }

  #endCalibration(ok, r) {
    this.#calibrating = null;
    if (!ok) { this.#log(`Calibración no completada: ${r}.`, 'error'); this.#hint('Calibración no completada. Intenta de nuevo.'); return; }
    this.#arbiter.requireNeutral(); this.#prevAxis = null;
    this.#setMode(this.#armed ? this.#mode : 'LOCAL');
    const n = r.neutral;
    this.#log(`Calibrado: neutral inclinación ${fmt(n.pitch)}°, lateral ${fmt(n.roll)}°${n.yaw === null ? ', sin alpha (cabina desactivada)' : `, rumbo ${fmt(n.yaw)}°`}.`, 'ok');
    this.#hint(this.#sim ? 'Calibrado (simulador: solo modo local).' : 'Calibrado. Modo local: prueba los gestos; luego «Armar envío» y mantén «Mantener».');
  }

  // ---------- estados ----------
  #setMode(m) {
    this.#mode = m;
    this.#el.mode.dataset.mode = m; this.#el.mode.textContent = MODE_TEXT[m];
    this.#el.arm.textContent = this.#armed ? 'Desarmar (local)' : m === 'ERROR' ? 'Rearmar envío' : 'Armar envío';
    this.#el.arm.setAttribute('aria-pressed', String(this.#armed));
    this.#el.arm.disabled = !this.#calib || !this.#live || this.#sim;
    this.#el.hold.disabled = !this.#armed;
    this.#el.sound.disabled = !this.#armed || !this.#catalog?.has('SONIDO');
    if (!this.#armed) this.#setEnable(false);
  }

  #syncMode() {
    if (this.#mode === 'ARMADO' && this.#ccBusy && this.#ccOwner === OWNER) this.#setMode('ENVIANDO');
    else if (this.#mode === 'ENVIANDO' && !this.#ccBusy) this.#setMode('ARMADO');
  }

  #arm() {
    const neutral = this.#orient?.tipo === 'neutral';
    const why = this.#sim ? 'El simulador de escritorio es solo local.' : !this.#calib ? 'Primero calibra.' : !this.#cmd.ready ? 'El catálogo del vehículo no ha cargado.'
      : !this.#isApiUp() ? 'La API de AWS no está disponible.' : !this.#isWsOpen() ? 'El WebSocket no está conectado.'
      : !neutral ? 'Vuelve el teléfono a la posición neutral.' : '';
    if (why) { this.#log(`No se puede armar: ${why}`, 'error'); this.#hint(why); return; }
    this.#arbiter.requireNeutral();                                   // nada pendiente se reproduce al rearmar
    this.#setMode('ARMADO');
    this.#log('Envío ARMADO: mantén presionado «Mantener» para mover.', 'ok');
    this.#hint('Armado. Mantén «Mantener» (o la barra espaciadora) e inclina el teléfono. Suelta para detener.');
  }

  #disarm(text) {
    this.#releaseAll('desarmado');
    this.#setMode(this.#calib ? 'LOCAL' : 'DESARMADO');
    this.#log(text);
  }

  #fail(text) {
    this.#log(`${text} Envío desarmado; rearma manualmente.`, 'error');
    if (this.#holding || this.#armed) this.#stopCmd();                // intenta DETENER si REST sigue accesible
    this.#cmd.release(OWNER);
    this.#clearMotion();
    this.#setMode('ERROR'); this.#hint(text);
  }

  /** DETENER del panel: prioridad absoluta y desarme (no se reanuda solo). */
  #emergencyStop(reason) {
    this.#stopCmd(); this.#cmd.release(OWNER);
    this.#clearMotion();
    this.#setCmd('DETENER', reason);
    if (this.#armed) this.#setMode('LOCAL');
    this.#log(`DETENER (${reason}).${this.#calib ? ' Envío desarmado.' : ''}`, 'ok');
  }

  #stopCmd() { this.#selfStop = true; try { this.#cmd.stop(); } finally { this.#selfStop = false; } }

  #clearMotion() {
    clearTimeout(this.#pulseTimer); this.#pulseTimer = null;
    this.#holding = null; this.#arbiter.requireNeutral();
  }

  #releaseAll(reason) {
    const had = this.#arbiter.requireNeutral() || this.#holding || this.#pulseTimer;
    clearTimeout(this.#pulseTimer); this.#pulseTimer = null;
    if (had && this.#armed) { this.#cmd.release(OWNER); this.#log(`Movimiento soltado (${reason}) → DETENER.`); }
    this.#holding = null;
  }

  // ---------- habilitación mantenida (hombre muerto) ----------
  #bindHold() {
    const h = this.#el.hold;
    const down = (e) => {
      if (h.disabled) return;
      e.preventDefault();
      try { h.setPointerCapture?.(e.pointerId); } catch { /* sin captura: igual se suelta con pointerup/blur */ }
      this.#setEnable(true);
    };
    const up = () => this.#setEnable(false);
    h.addEventListener('pointerdown', down);
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) h.addEventListener(ev, up);
    h.addEventListener('contextmenu', (e) => e.preventDefault());
    h.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat && !h.disabled) { e.preventDefault(); this.#setEnable(true); } });
    h.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') this.#setEnable(false); });
    h.addEventListener('blur', up);
  }

  #setEnable(on) {
    if (on === this.#enable) return;
    this.#enable = on;
    this.#el.hold.setAttribute('aria-pressed', String(on));
    this.#el.hold.textContent = on ? 'Moviendo… (suelta para detener)' : 'Mantener para mover';
    if (!on && this.#armed) { this.#releaseAll('habilitación soltada'); this.#hint('Habilitación soltada: vuelve a neutral y mantén «Mantener» para seguir.'); }
    else if (on) this.#arbiter.requireNeutral();                      // exige neutral antes de mover
  }

  // ---------- acciones ----------
  #act(a) {
    const local = !this.#armed;
    if (a.type === 'shake' && !a.key) { this.#setGesto(`Sacudida ${a.gesto.toLowerCase()}`); this.#log(`Sacudida ${a.gesto.toLowerCase()}: no hay comando en el catálogo.`); return; }
    const key = a.type === 'stop' || a.type === 'release' ? 'DETENER' : a.key;
    const say = a.type === 'stop' ? `DETENER (${a.reason})` : a.type === 'release' ? 'Neutral → DETENER' : a.type === 'shake' ? `${this.#name(a.key)} (pulso ${S.SHAKE.PULSE_MS} ms)` : this.#name(a.key);
    if (a.type === 'shake') this.#setGesto(`Sacudida ${a.gesto.toLowerCase()}`);
    this.#setCmd(key, local ? 'simulado' : a.type === 'stop' ? a.reason : '');
    if (local) { this.#log(`Simulado: ${say}`); return; }

    this.#lastSendAt = performance.now();
    clearTimeout(this.#pulseTimer); this.#pulseTimer = null;
    if (a.type === 'stop') { this.#stopCmd(); this.#cmd.release(OWNER); this.#holding = null; this.#log(`Solicitado: ${say}`); return; }
    if (a.type === 'release') { if (this.#holding) this.#cmd.release(OWNER); this.#holding = null; this.#log('Solicitado: neutral → DETENER'); return; }
    if (this.#holding) this.#cmd.release(OWNER);                       // cambio de dirección: soltar y pedir el nuevo
    this.#holding = null;
    if (!this.#cmd.press(a.key, OWNER)) { this.#fail(`No se pudo solicitar ${say} (control ocupado).`); return; }
    this.#holding = a.key; this.#log(`Solicitado: ${say}`);
    if (a.type === 'shake') {                                         // pulso simulado: a los 500 ms se suelta → DETENER
      this.#pulseTimer = setTimeout(() => {
        this.#pulseTimer = null;
        if (this.#holding === a.key) { this.#cmd.release(OWNER); this.#holding = null; this.#log(`Fin del pulso de ${this.#name(a.key)} → DETENER`); }
      }, S.SHAKE.PULSE_MS);
    }
  }

  /** Mecanismos restantes del catálogo con botón táctil (p. ej. SONIDO): una sola solicitud. */
  #touchPulse(key) {
    if (!this.#armed || this.#holding || this.#ccBusy) { this.#hint('Suelta el movimiento antes de usar este botón.'); return; }
    this.#lastSendAt = performance.now();
    if (this.#cmd.pulse(key, OWNER)) { this.#setCmd(key, 'botón'); this.#log(`Solicitado: ${this.#name(key)} (botón)`); }
  }

  // ---------- evidencia: aceptación HTTP y evento WSS ----------
  #onAction(a) {
    if (!this.#open || performance.now() - this.#lastSendAt > 8000) return;     // solo lo originado aquí
    if (a.kind === 'ok') {
      if (a.steps?.accepted) { this.#el.http.textContent = 'Aceptado por la API'; this.#el.http.dataset.ok = 'true'; }
      if (a.steps?.event) { this.#el.wss.textContent = 'Evento recibido'; this.#log(a.text, 'ok'); }
      else if (a.steps?.accepted) this.#el.wss.textContent = 'Esperando evento…';
    } else if (a.kind === 'error') {
      this.#el.http.textContent = 'Error'; this.#el.http.dataset.ok = 'false';
      if (this.#armed) this.#fail(a.text);
    }
  }

  // ---------- simulador de escritorio (solo local) ----------
  #bindSim() {
    const e = this.#el;
    const feed = () => {
      if (!this.#sim) return;
      const t = performance.now();
      this.#onOrientation({ alpha: Number(e['sim-alpha'].value), beta: Number(e['sim-beta'].value), gamma: Number(e['sim-gamma'].value), absolute: false, angle: 0, t });
    };
    e.sim.addEventListener('toggle', () => {
      if (!e.sim.open || this.#sim) return;
      if (this.#sensors.running) this.#powerOff();
      this.#sim = true; this.#sens('sim', 'Simulador'); this.#setMode(this.#calib ? 'LOCAL' : 'DESARMADO');
      this.#log('Simulador de escritorio activo: SOLO modo local, nunca envía comandos.');
      this.#hint('Simulador: mueve los deslizadores y pulsa «Calibrar».');
    });
    for (const id of ['sim-beta', 'sim-gamma', 'sim-alpha']) e[id].addEventListener('input', feed);
    // el simulador alimenta 20 muestras/s para que no se consideren datos atrasados
    setInterval(() => { if (this.#sim && this.#open) feed(); }, 50);
    const shake = (dir) => {
      if (!this.#sim) return;
      const t0 = performance.now(), seq = [[0, 0], [40, 7 * dir], [90, 8 * dir], [170, -6 * dir], [230, -3 * dir], [300, 0]];
      for (const [dt, av] of seq) setTimeout(() => this.#onMotion({ acceleration: { x: 0, y: 0, z: av }, accelerationIncludingGravity: null, rotationRate: null, interval: 16, t: t0 + dt, simAv: av }), dt);
    };
    e['sim-up'].addEventListener('click', () => shake(1));
    e['sim-down'].addEventListener('click', () => shake(-1));
  }

  // ---------- interfaz ----------
  #render(valid, orient) {
    const o = this.#o, m = this.#m, e = this.#el;
    e.alpha.textContent = `${fmt(o?.alpha)}°`; e.beta.textContent = `${fmt(o?.beta)}°`; e.gamma.textContent = `${fmt(o?.gamma)}°`;
    const a = m?.acceleration ?? m?.accelerationIncludingGravity;
    e.ax.textContent = fmt(a?.x, 1); e.ay.textContent = fmt(a?.y, 1); e.az.textContent = fmt(a?.z, 1);
    e.av.textContent = this.#av === null ? '—' : `${fmt(this.#av, 1)} (${this.#avSrc})`;
    e.src.textContent = !m ? '—' : m.acceleration ? 'sin gravedad' : m.accelerationIncludingGravity ? (gravityValid(this.#gravity, ST) ? 'con gravedad (estimada)' : 'con gravedad (estimando…)') : 'no disponible';
    if (this.#live && this.#o && !isValidOrientation(this.#o)) this.#sens('off', 'Sin datos');
    else if (this.#live && !valid && this.#o) this.#sens('off', 'Datos atrasados');
    else if (this.#live && valid) this.#sens(this.#sim ? 'sim' : 'on', this.#sim ? 'Simulador' : 'Activos');

    const r = this.#rel;
    const p = r ? Math.max(-45, Math.min(45, r.pitch)) : 0, q = r ? Math.max(-45, Math.min(45, r.roll)) : 0, y = r?.yaw ?? 0;
    e.phone.style.transform = `rotateX(${p}deg) rotateY(${q}deg) rotateZ(${-y}deg)`;
    e.bubble.style.transform = `translate(${(q / 45) * 42}px, ${(-p / 45) * 42}px)`;
    e.needle.style.transform = `rotate(${-y}deg)`;
    e.bubble.dataset.state = !r ? 'off' : orient?.tipo === 'comando' ? 'on' : orient?.tipo === 'conflicto' || orient?.tipo === 'invalido' ? 'bad' : 'idle';

    if (this.#shake.phase === 'fase1' || this.#shake.phase === 'lock') this.#setGesto(this.#shake.phase === 'fase1' ? 'Sacudida…' : 'Bloqueo tras sacudida');
    else if (!r) this.#setGesto(this.#calib ? 'Sin datos' : 'Sin calibrar');
    else if (orient?.tipo === 'comando') this.#setGesto(`${AXIS_TEXT[orient.axis][orient.dir]} (${fmt(r[orient.axis])}°)`);
    else if (orient?.tipo === 'neutral' && orient.axis) this.#setGesto(`${AXIS_TEXT[orient.axis][orient.dir]} · sin código`);
    else if (orient?.tipo === 'conflicto') this.#setGesto(`Conflicto: ${orient.nota}`);
    else if (orient?.tipo === 'invalido') this.#setGesto(orient.nota);
    else this.#setGesto(this.#arbiter.needNeutral && this.#armed ? 'Neutral (esperando)' : 'Neutral');
  }

  #renderKeys() {
    const k = this.#keys(), c = this.#catalog;
    const row = (gesto, key, fallback) => {
      const tr = document.createElement('tr');
      const cmd = key ? c.get(key) : null;
      for (const t of [gesto, cmd ? `${cmd.label} · código ${cmd.codigo}` : fallback]) { const td = document.createElement('td'); td.textContent = t; tr.append(td); }
      return tr;
    };
    const stop = c?.stop;
    this.#el.keys.replaceChildren(
      row('Inclinar hacia delante', k.forward, 'No existe en el catálogo'),
      row('Inclinar hacia atrás', k.back, 'No existe en el catálogo'),
      row('Inclinar a la izquierda (orugas)', k.left, 'No existe en el catálogo'),
      row('Inclinar a la derecha (orugas)', k.right, 'No existe en el catálogo'),
      row('Girar en horizontal (cabina)', k.cabinLeft ?? k.cabinRight, 'Sin comando de cabina: solo se muestra'),
      row(`Sacudida arriba (pulso ${S.SHAKE.PULSE_MS} ms)`, k.up, 'No existe en el catálogo'),
      row(`Sacudida abajo (pulso ${S.SHAKE.PULSE_MS} ms)`, k.down, 'No existe en el catálogo'),
      row('Neutral · soltar «Mantener» · conflicto', stop ? 'DETENER' : null, 'El catálogo no tiene DETENER'),
    );
  }

  #links() {
    const rds = this.#getRds();
    this.#el.links.textContent = `WSS ${this.#isWsOpen() ? '✓' : '✗'} · API ${this.#isApiUp() ? '✓' : '✗'} · RDS ${rds === 'up' ? '✓' : rds === 'down' ? '✗' : 'sin verificar'}`;
    this.#el.wss.dataset.ok = String(this.#isWsOpen());
  }

  #name(key) { return this.#catalog?.get(key)?.say ?? humanize(key); }
  #setCmd(key, note) { this.#el.cmd.textContent = `${this.#name(key)}${note ? ` · ${note}` : ''}`; }
  #setGesto(t) { if (this.#el.gesto.textContent !== t) this.#el.gesto.textContent = t; }
  #sens(state, text) { if (this.#el.sens.textContent !== text) { this.#el.sens.dataset.state = state; this.#el.sens.textContent = text; } }
  #hint(t) { this.#el.hint.textContent = t; }
  #log(text, kind = '') {
    const li = document.createElement('li');
    if (kind) li.dataset.kind = kind;
    const time = document.createElement('time');
    time.textContent = new Date().toLocaleTimeString('es-MX', { hour12: false });
    li.append(time, ' ', text);                                       // textContent: nunca innerHTML con datos remotos
    this.#el.log.prepend(li);
    while (this.#el.log.children.length > 10) this.#el.log.lastElementChild.remove();
  }
}
