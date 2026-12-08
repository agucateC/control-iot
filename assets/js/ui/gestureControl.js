import { CONFIG } from '../config.js';
import { HandTracker } from '../cv/handTracker.js';
import { HandOverlay } from '../cv/handOverlay.js';
import { calibrate, interpret, DEFAULT_THRESHOLDS } from '../cv/gestureEngine.js';
import { GestureArbiter } from '../cv/gestureArbiter.js';
import { humanize } from '../domain/catalog.js';

const G = CONFIG.GESTURES;
const OWNER = 'gesture';
const T = { ...DEFAULT_THRESHOLDS, ...G.THRESHOLDS };
const MODE_TEXT = { DESARMADO: 'Desarmado', LOCAL: 'Local (simulación)', ARMADO: 'Armado', ENVIANDO: 'Enviando…', ERROR: 'Error' };
const GESTO_TEXT = { PUNO: 'Puño', ABIERTA: 'Abierta', ADELANTE: 'Abierta → Avanzar', IZQUIERDA: 'Inclinada ← Girar izq.', DERECHA: 'Inclinada → Girar der.',
  ATRAS: '«V» → Retroceder', INDICE_ARRIBA: 'Índice ↑ Subir garra', INDICE_ABAJO: 'Índice ↓ Bajar garra', OK: '«OK» → Sonido', OTRO: '—' };
const LABEL = { left: 'Izquierda', right: 'Derecha' };

/**
 * Control por señas con AMBAS manos (5.1). Estados: DESARMADO → (calibrar) LOCAL → (armar) ARMADO ⇄ ENVIANDO; ERROR exige rearme.
 *  - Mano izquierda: desplazamiento (abierta = avanzar, inclinada = girar, «V» = retroceder).
 *  - Mano derecha: mecanismos (índice arriba/abajo = garra, «OK» = sonido).
 *  - Ambos puños = DETENER inmediato. Pérdida o ambigüedad 200 ms = DETENER. Conflicto entre manos = DETENER.
 * Todo envío pasa por el CommandController (la misma tubería del joystick): un solo movimiento activo y DETENER prioritario.
 * La aceptación HTTP y el evento WSS prueban el mensaje, NO la ejecución física.
 */
export class GestureControl {
  #btn; #cmd; #isWsOpen; #isApiUp; #onOpen;
  #el = {}; #tracker; #overlay; #arbiter = new GestureArbiter({ timing: { STABLE_MS: G.STABLE_MS, LOSS_MS: G.LOSS_MS } });
  #mode = 'DESARMADO'; #open = false; #busy = false; #calib = null; #calibrating = null; #prev = {};
  #holding = null; #pendingPulse = null; #ccBusy = false; #ccOwner = null; #lastSendAt = 0; #lastCmdText = ''; #selfStop = false;

  /** @param createTracker fábrica de la cámara (inyectable: las pruebas usan manos sintéticas sin cámara) */
  constructor({ button, root = document, commandController, isWsOpen = () => false, isApiUp = () => false, onOpen = () => {}, createTracker = (o) => new HandTracker(o) }) {
    this.#onOpen = onOpen;
    this.#btn = button; this.#cmd = commandController; this.#isWsOpen = isWsOpen; this.#isApiUp = isApiUp;
    for (const id of ['panel', 'video', 'canvas', 'hint', 'mode', 'cam', 'left', 'right', 'cmd', 'http', 'wss', 'calib', 'arm', 'stop', 'close', 'log']) this.#el[id] = root.getElementById(`cv-${id}`);
    this.#tracker = createTracker({ video: this.#el.video, config: G, onFrame: (f) => this.#frame(f) });
    this.#overlay = new HandOverlay(this.#el.canvas);

    this.#btn.addEventListener('click', () => (this.#open ? this.stop() : this.start()));
    this.#el.close.addEventListener('click', () => this.stop());
    this.#el.calib.addEventListener('click', () => this.#startCalibration());
    this.#el.arm.addEventListener('click', () => (this.#armed ? this.#disarm('Envío deshabilitado: modo local.') : this.#arm()));
    this.#el.stop.addEventListener('click', () => this.#emergencyStop('botón DETENER'));
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.#open) this.stop(); });   // página oculta → se apaga y suelta
    this.#cmd.on('lock', (l) => { this.#ccBusy = l.sending; this.#ccOwner = l.owner; this.#syncMode(); this.#flushPulse(); });
    this.#cmd.on('forceRelease', ({ owner }) => {
      if (owner !== OWNER || this.#selfStop) return;
      // DETENER desde otro control (botón grande, Esc): se desarma para que el vehículo no vuelva a arrancar solo.
      this.#holding = null; this.#pendingPulse = null; this.#arbiter.reset();
      if (this.#armed) { this.#setMode('LOCAL'); this.#log('DETENER externo: envío desarmado. Rearma para continuar.'); }
    });
    this.#cmd.on('action', (a) => this.#onAction(a));
  }

  get active() { return this.#open; }
  get #armed() { return this.#mode === 'ARMADO' || this.#mode === 'ENVIANDO'; }

  // ---------- ciclo de vida ----------
  async start() {
    if (this.#open || this.#busy) return;
    this.#onOpen();                                           // fuente exclusiva: cierra los sensores
    this.#open = true; this.#btn.dataset.state = 'sending'; this.#btn.setAttribute('aria-pressed', 'true');
    this.#el.panel.hidden = false; this.#setMode('DESARMADO'); this.#cam('loading', 'Cargando…');
    this.#hint('Abriendo cámara y cargando el modelo de manos…');
    try { await this.#tracker.start(); }
    catch (e) { this.#log(e.message, 'error'); this.#cam('off', 'Error'); this.#hint(e.message); this.#btn.dataset.state = 'error'; return; }
    if (!this.#open) return;
    this.#btn.dataset.state = 'listening'; this.#cam('on', 'Activa');
    this.#hint(this.#calib ? 'Calibrado. Arma el envío cuando quieras controlar el vehículo.' : 'Pulsa «Calibrar» y muestra las dos manos abiertas.');
    if (this.#calib) this.#setMode('LOCAL');
    this.#log('Cámara activa (el video no sale de este equipo).');
  }

  /** Apaga la cámara y suelta lo sostenido (DETENER solo si había un movimiento activo). */
  stop() {
    if (!this.#open) return;
    this.#open = false; this.#calibrating = null;
    this.#tracker.stop(); this.#overlay.clear();
    this.#releaseAll('cámara cerrada');
    this.#setMode('DESARMADO'); this.#cam('off', 'Apagada');
    this.#btn.dataset.state = 'idle'; this.#btn.setAttribute('aria-pressed', 'false');
    this.#el.panel.hidden = true;
  }

  setBusy(busy) { this.#busy = busy; this.#btn.disabled = busy; if (busy) this.stop(); }

  /** Cambios reales de WSS / API: si falla algo con el envío armado → ERROR, DETENER si REST sigue accesible y rearme manual. */
  onLinks() {
    this.#el.wss.dataset.ok = String(this.#isWsOpen());
    if (!this.#armed) return;
    if (!this.#isWsOpen()) this.#fail('WebSocket desconectado.');
    else if (!this.#isApiUp()) this.#fail('La API de AWS no responde.');
  }

  // ---------- estados ----------
  #setMode(m) {
    this.#mode = m;
    this.#el.mode.dataset.mode = m; this.#el.mode.textContent = MODE_TEXT[m];
    this.#el.arm.textContent = this.#armed ? 'Desarmar (local)' : m === 'ERROR' ? 'Rearmar envío' : 'Armar envío';
    this.#el.arm.setAttribute('aria-pressed', String(this.#armed));
    this.#el.arm.disabled = !this.#calib || !this.#open;
  }
  #syncMode() {
    if (this.#mode === 'ARMADO' && this.#ccBusy && this.#ccOwner === OWNER) this.#setMode('ENVIANDO');
    else if (this.#mode === 'ENVIANDO' && !this.#ccBusy) this.#setMode('ARMADO');
  }

  #arm() {
    const why = !this.#calib ? 'Primero calibra.' : !this.#cmd.ready ? 'El catálogo del vehículo no ha cargado.'
      : !this.#isApiUp() ? 'La API de AWS no está disponible.' : !this.#isWsOpen() ? 'El WebSocket no está conectado.' : '';
    if (why) { this.#log(`No se puede armar: ${why}`, 'error'); this.#hint(why); return; }
    this.#arbiter.reset();                                   // nada pendiente se reproduce al rearmar
    this.#setMode('ARMADO');
    this.#log('Envío ARMADO: los gestos estables se envían a la API.', 'ok');
    this.#hint('Armado. Ambos puños o DETENER paran de inmediato.');
  }

  #disarm(text) {
    this.#releaseAll('desarmado');
    this.#setMode(this.#calib ? 'LOCAL' : 'DESARMADO');
    this.#log(text);
  }

  #fail(text) {
    this.#log(`${text} Envío desarmado; rearma manualmente.`, 'error');
    if (this.#holding || this.#armed) this.#stopCmd();      // intenta DETENER si REST sigue accesible
    this.#cmd.release(OWNER);
    this.#holding = null; this.#pendingPulse = null; this.#arbiter.reset();
    this.#setMode('ERROR'); this.#hint(text);
  }

  /** DETENER del panel: prioridad absoluta y desarme (no se reanuda solo). */
  #emergencyStop(reason) {
    this.#stopCmd(); this.#cmd.release(OWNER);
    this.#holding = null; this.#pendingPulse = null; this.#arbiter.reset();
    this.#setCmd('DETENER', reason);
    if (this.#armed) this.#setMode('LOCAL');
    this.#log(`DETENER (${reason}).${this.#calib ? ' Envío desarmado.' : ''}`, 'ok');
  }

  #stopCmd() { this.#selfStop = true; try { this.#cmd.stop(); } finally { this.#selfStop = false; } }

  #releaseAll(reason) {
    const had = this.#arbiter.reset();
    if ((had || this.#holding) && this.#armed) { this.#cmd.release(OWNER); this.#log(`Movimiento soltado (${reason}) → DETENER.`); }
    this.#holding = null; this.#pendingPulse = null;
  }

  // ---------- calibración ----------
  #startCalibration() {
    if (!this.#tracker.running) return;
    if (this.#armed) this.#disarm('Envío desarmado para calibrar.');
    this.#calibrating = { since: null, started: performance.now() };
    this.#hint('Calibrando: muestra las DOS manos abiertas, derechas y quietas…');
    this.#log('Calibración iniciada.');
  }

  #calibrationStep(f) {
    const c = this.#calibrating;
    const r = calibrate(f.hands, { aspect: f.aspect, swap: this.#calib?.swap ?? true, t: T });
    if (!r.ok) {
      c.since = null; this.#hint(`Calibrando: ${r.motivo}`);
      if (f.t - c.started > 10000) { this.#calibrating = null; this.#log(`Calibración cancelada: ${r.motivo}`, 'error'); this.#hint('Calibración no completada. Intenta de nuevo.'); }
      return;
    }
    c.since ??= f.t;
    if (f.t - c.since < G.CALIB_MS) { this.#hint('Calibrando: quieto…'); return; }
    this.#calibrating = null;
    this.#calib = { swap: r.swap, neutral: r.neutral, palm: r.palm };
    this.#prev = {};
    this.#setMode(this.#armed ? this.#mode : 'LOCAL');
    this.#log(`Calibrado: neutral izq. ${r.neutral.left.toFixed(0)}°, der. ${r.neutral.right.toFixed(0)}°${r.swap ? '' : ' (lateralidad corregida)'}.`, 'ok');
    this.#hint('Calibrado. Modo local: prueba los gestos; luego «Armar envío».');
  }

  // ---------- cada fotograma ----------
  #frame(f) {
    if (!this.#open) return;
    if (this.#calibrating) this.#calibrationStep(f);
    const calib = this.#calib ?? { swap: true, neutral: { left: 0, right: 0 } };
    const res = interpret(f.hands, { aspect: f.aspect, calib, prev: this.#prev, t: T });
    this.#prev = { left: res.manos.left?.gesto ?? null, right: res.manos.right?.gesto ?? null };

    const sides = f.hands.map((h, i) => ({ h, side: null, i }));
    const used = new Set();
    for (const s of sides) {
      const left = (h) => (calib.swap ? h.handedness !== 'Left' : h.handedness === 'Left');
      s.side = left(s.h) ? 'left' : 'right';
      if (used.has(s.side)) s.side = null; else used.add(s.side);
    }
    this.#overlay.draw(sides.filter((s) => s.side).map(({ h, side }) => ({ landmarks: h.landmarks, side,
      label: `${LABEL[side]} · ${GESTO_TEXT[res.manos[side]?.gesto] ?? '—'}` })), f.width, f.height);
    this.#el.left.textContent = res.manos.left ? `${GESTO_TEXT[res.manos.left.gesto]} (${res.manos.left.roll.toFixed(0)}°)` : 'Sin mano';
    this.#el.right.textContent = res.manos.right ? GESTO_TEXT[res.manos.right.gesto] : 'Sin mano';

    if (!this.#calib || this.#calibrating || this.#mode === 'ERROR' || this.#mode === 'DESARMADO') return;
    for (const a of this.#arbiter.update(res, f.t)) this.#act(a);
  }

  #act(a) {
    const local = !this.#armed;
    const say = a.type === 'stop' ? `DETENER (${a.reason})` : a.type === 'release' ? 'Soltar → DETENER' : humanize(a.key);
    this.#setCmd(a.type === 'stop' ? 'DETENER' : a.type === 'release' ? 'DETENER' : a.key, local ? 'simulado' : a.type === 'stop' ? a.reason : '');
    if (local) { this.#log(`Simulado: ${say}`); return; }

    this.#lastSendAt = performance.now();
    if (a.type === 'stop') { this.#stopCmd(); this.#cmd.release(OWNER); this.#holding = null; this.#pendingPulse = null; this.#log(`Solicitado: ${say}`); return; }
    if (a.type === 'release') { if (this.#holding) this.#cmd.release(OWNER); this.#holding = null; this.#log('Solicitado: soltar → DETENER'); return; }
    if (a.type === 'pulse') { if (this.#holding) { this.#cmd.release(OWNER); this.#holding = null; } this.#pendingPulse = a.key; this.#flushPulse(); return; }
    // set: cambio de dirección = soltar (DETENER) y pedir el nuevo movimiento; el CommandController evita duplicados
    if (this.#holding) this.#cmd.release(OWNER);
    this.#holding = null;
    if (this.#cmd.press(a.key, OWNER)) { this.#holding = a.key; this.#log(`Solicitado: ${say}`); }
    else this.#fail(`No se pudo solicitar ${say} (control ocupado).`);
  }

  /** Una acción puntual espera a que no haya envío en curso (si no, el controlador la rechazaría). */
  #flushPulse() {
    if (!this.#pendingPulse || this.#ccBusy || (this.#ccOwner && this.#ccOwner !== OWNER) || !this.#armed) return;
    const k = this.#pendingPulse; this.#pendingPulse = null;
    if (this.#cmd.pulse(k, OWNER)) this.#log(`Solicitado: ${humanize(k)}`);
  }

  // ---------- evidencia: aceptación HTTP y evento WSS ----------
  #onAction(a) {
    if (!this.#open || performance.now() - this.#lastSendAt > 8000) return;     // solo lo originado por señas
    if (a.kind === 'ok') {
      if (a.steps?.accepted) this.#el.http.textContent = 'Aceptado por la API';
      this.#el.http.dataset.ok = 'true';
      if (a.steps?.event) { this.#el.wss.textContent = 'Evento recibido'; this.#log(a.text, 'ok'); }
      else if (a.steps?.accepted) { this.#el.wss.textContent = 'Esperando evento…'; if (a.text !== this.#lastCmdText) this.#log(a.text); }
      this.#lastCmdText = a.text;
    } else if (a.kind === 'error') {
      this.#el.http.textContent = 'Error'; this.#el.http.dataset.ok = 'false';
      if (this.#armed) this.#fail(a.text);
    }
  }

  // ---------- interfaz ----------
  #setCmd(key, note) { this.#el.cmd.textContent = `${humanize(key)}${note ? ` · ${note}` : ''}`; }
  #cam(state, text) { this.#el.cam.dataset.state = state; this.#el.cam.textContent = text; }
  #hint(t) { this.#el.hint.textContent = t; }
  #log(text, kind = '') {
    const li = document.createElement('li');
    if (kind) li.dataset.kind = kind;
    const time = document.createElement('time');
    time.textContent = new Date().toLocaleTimeString('es-MX', { hour12: false });
    li.append(time, ' ', text);                                       // textContent: nunca innerHTML con datos remotos
    this.#el.log.prepend(li);
    while (this.#el.log.children.length > 8) this.#el.log.lastElementChild.remove();
  }
}
