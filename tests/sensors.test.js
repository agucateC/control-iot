/**
 * Pruebas unitarias 5.2 con muestras SINTÉTICAS (sin teléfono, sin red): orientación, sacudidas, árbitro y lector de sensores.
 * Abre tests/sensors-tests.html con un servidor local (python -m http.server).
 */
import { wrap180, circularMean, screenAxes, smooth, toAxes, calibrateOrientation, relative, interpretOrientation, isValidOrientation, DEFAULT_ORIENTATION as OT }
  from '../assets/js/sensors/orientationEngine.js';
import { upFromOrientation, verticalAccel, updateGravity, gravityValid, initialShake, stepShake, DEFAULT_SHAKE as ST, G0 } from '../assets/js/sensors/shakeEngine.js';
import { SensorArbiter } from '../assets/js/sensors/sensorArbiter.js';
import { SensorManager } from '../assets/js/sensors/sensorManager.js';

const results = [];
const pending = [];
const test = (name, fn) => {
  try {
    const r = fn();
    if (r && typeof r.then === 'function') pending.push(r.then(() => results.push({ name, ok: true }), (e) => results.push({ name, ok: false, error: e.message })));
    else results.push({ name, ok: true });
  } catch (e) { results.push({ name, ok: false, error: e.message }); }
};
const eq = (a, b, msg = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} esperado ${JSON.stringify(b)}, obtenido ${JSON.stringify(a)}`); };
const near = (a, b, tol, msg = '') => { if (!(Math.abs(a - b) <= tol)) throw new Error(`${msg} esperado ≈${b}, obtenido ${a}`); };
const KEYS = { forward: 'AVANZAR', back: 'RETROCEDER', left: 'GIRAR_IZQUIERDA', right: 'GIRAR_DERECHA', cabinLeft: null, cabinRight: null };
const I = (d, prev = null, keys = KEYS) => interpretOrientation(d, { keys, prev, t: OT });

/** Sacudida sintética: impulso de `peak` m/s² durante `pushMs` y frenado contrario de `brake` m/s². */
function shakeSeq({ dir = 1, peak = 7, brake = 6, pushMs = 120, brakeMs = 80, t0 = 0, dt = 16 } = {}) {
  const out = [];
  for (let t = 0; t <= pushMs + brakeMs + 64; t += dt) {
    const av = t < pushMs ? peak * dir : t < pushMs + brakeMs ? -brake * dir : 0;
    out.push({ av, t: t0 + t });
  }
  return out;
}
function runShake(seq, s = initialShake()) {
  const gestos = [];
  for (const x of seq) { const r = stepShake(s, x, ST); s = r.state; if (r.gesto) gestos.push([r.gesto, x.t]); }
  return { gestos, state: s };
}

export async function run() {
  results.length = 0; pending.length = 0;

  // ---------- orientación ----------
  test('wrap180: cruce 359°/0° sin salto', () => { eq(wrap180(1 - 359), 2); eq(wrap180(359 - 1), -2); eq(wrap180(180), -180); eq(wrap180(-190), 170); });
  test('media circular de 358°, 0°, 2° = 0°', () => near(wrap180(circularMean([358, 0, 2])), 0, 1e-9));
  test('ejes de pantalla en vertical y horizontal', () => {
    eq(screenAxes(40, 5, 0), { pitch: 40, roll: 5 });
    eq(screenAxes(40, 5, 90), { pitch: -5, roll: 40 });
    eq(screenAxes(40, 5, 180), { pitch: -40, roll: -5 });
    eq(screenAxes(40, 5, 270), { pitch: 5, roll: -40 });
  });
  test('muestras null o NaN no son válidas; alpha null sí (solo sin cabina)', () => {
    eq(isValidOrientation({ alpha: 1, beta: null, gamma: 0 }), false);
    eq(isValidOrientation({ alpha: 1, beta: NaN, gamma: 0 }), false);
    eq(isValidOrientation(null), false);
    eq(isValidOrientation({ alpha: null, beta: 40, gamma: 0 }), true);
    eq(toAxes({ alpha: null, beta: 40, gamma: 0 }).yaw, null);
  });
  test('filtro: suaviza el ruido y cruza 359°/0° por el camino corto', () => {
    let f = null;
    for (const yaw of [358, 359, 0, 1, 2]) f = smooth(f, { pitch: 0, roll: 0, yaw }, 0.5);
    near(wrap180(f.yaw), 0.8, 1.5, 'yaw');
    let p = null; const noisy = [40, 42, 38, 41, 39, 40, 42, 38];
    for (const v of noisy) p = smooth(p, { pitch: v, roll: 0, yaw: null }, 0.25);
    near(p.pitch, 40, 1.5, 'pitch');
  });
  test('calibración: quieto → neutral; con movimiento → rechazada', () => {
    const quiet = Array.from({ length: 12 }, (_, i) => ({ pitch: 45 + (i % 2) * 0.5, roll: -2, yaw: 359 + (i % 3) }));
    const r = calibrateOrientation(quiet);
    eq(r.ok, true); near(r.neutral.pitch, 45.25, 0.01); near(wrap180(r.neutral.yaw), 0, 1.5, 'yaw cerca de 0 aunque cruza 359°/0°');
    eq(calibrateOrientation(quiet.map((s, i) => ({ ...s, pitch: 45 + i }))).ok, false);
    eq(calibrateOrientation(quiet.slice(0, 2)).ok, false, 'pocas muestras');
  });
  test('relativo: signos (+pitch = adelante con beta menor) y alpha circular', () => {
    const n = { pitch: 45, roll: 0, yaw: 355 };
    const d = relative({ pitch: 25, roll: 12, yaw: 10 }, n, OT.SIGNS);
    eq(d.pitch, 20); eq(d.roll, 12); eq(d.yaw, 15);
  });
  test('neutral dentro de la zona muerta (9°)', () => eq(I({ pitch: 9, roll: -9, yaw: 14 }).tipo, 'neutral'));
  test('adelante / atrás / izquierda / derecha', () => {
    eq(I({ pitch: 15, roll: 0, yaw: 0 }).comando, 'AVANZAR');
    eq(I({ pitch: -15, roll: 0, yaw: 0 }).comando, 'RETROCEDER');
    eq(I({ pitch: 0, roll: -15, yaw: 0 }).comando, 'GIRAR_IZQUIERDA');
    eq(I({ pitch: 0, roll: 15, yaw: 0 }).comando, 'GIRAR_DERECHA');
  });
  test('histéresis: se mantiene hasta bajar de 6°', () => {
    const prev = { axis: 'pitch', dir: 1 };
    eq(I({ pitch: 7, roll: 0, yaw: 0 }, prev).comando, 'AVANZAR');
    eq(I({ pitch: 7, roll: 0, yaw: 0 }).tipo, 'neutral', 'sin previo no arranca con 7°');
    eq(I({ pitch: 5, roll: 0, yaw: 0 }, prev).tipo, 'neutral');
  });
  test('conflicto: dos ejes parecidos → conflicto; uno dominante → gana', () => {
    eq(I({ pitch: 15, roll: 14, yaw: 0 }).tipo, 'conflicto');
    eq(I({ pitch: 25, roll: 12, yaw: 0 }).comando, 'AVANZAR');
  });
  test('cabina sin comando en el catálogo: se muestra pero no envía', () => {
    const r = I({ pitch: 0, roll: 0, yaw: 30 });
    eq([r.tipo, r.axis, r.nota], ['neutral', 'yaw', 'sin comando en el catálogo']);
    eq(I({ pitch: 0, roll: 0, yaw: 30 }, null, { ...KEYS, cabinLeft: 'CAB_I', cabinRight: 'CAB_D' }).comando, 'CAB_I');
    eq(I({ pitch: 0, roll: 0, yaw: -30 }, null, { ...KEYS, cabinLeft: 'CAB_I', cabinRight: 'CAB_D' }).comando, 'CAB_D');
    eq(I({ pitch: 0, roll: 0, yaw: 12 }).tipo, 'neutral', 'zona muerta de cabina 15°');
  });
  test('fuera de rango o sin datos → inválido', () => {
    eq(I({ pitch: 80, roll: 0, yaw: 0 }).tipo, 'invalido');
    eq(I({ pitch: null, roll: 0, yaw: 0 }).tipo, 'invalido');
    eq(I(null).tipo, 'invalido');
  });

  // ---------- sacudidas ----------
  test('vector arriba: plano (0,0,1) y de pie (0,1,0)', () => {
    const f = upFromOrientation(0, 0), u = upFromOrientation(90, 0);
    near(f[2], 1, 1e-9); near(u[1], 1, 1e-9); near(u[2], 0, 1e-9);
    eq(upFromOrientation(null, 0), null);
  });
  test('proyección vertical con acceleration (sin gravedad)', () => {
    near(verticalAccel({ acceleration: { x: 0, y: 6, z: 0 } }, { orientation: { beta: 90, gamma: 0 } }).av, 6, 1e-9, 'de pie');
    near(verticalAccel({ acceleration: { x: 0, y: 0, z: 6 } }, { orientation: { beta: 0, gamma: 0 } }).av, 6, 1e-9, 'plano');
    near(verticalAccel({ acceleration: { x: 6, y: 0, z: 0 } }, { orientation: { beta: 0, gamma: 0 } }).av, 0, 1e-9, 'horizontal no cuenta');
  });
  test('acceleration null: usa gravedad estimada solo si es fiable', () => {
    let g = null;
    for (let i = 0; i < 25; i++) g = updateGravity(g, { x: 0, y: G0, z: 0 });
    eq(gravityValid(g), true);
    const r = verticalAccel({ acceleration: null, accelerationIncludingGravity: { x: 0, y: G0 + 6, z: 0 } }, { gravity: g });
    eq(r.fuente, 'estimada'); near(r.av, 6, 1e-6);
    let g2 = null; for (let i = 0; i < 5; i++) g2 = updateGravity(g2, { x: 0, y: G0, z: 0 });
    eq(verticalAccel({ acceleration: null, accelerationIncludingGravity: { x: 0, y: 15, z: 0 } }, { gravity: g2 }).av, null, 'pocas muestras');
    let g3 = null; for (let i = 0; i < 25; i++) g3 = updateGravity(g3, { x: 0, y: 4, z: 0 });
    eq(gravityValid(g3), false, 'magnitud lejos de 9.81');
  });
  test('sacudida hacia arriba: un solo gesto (el frenado no cuenta)', () => eq(runShake(shakeSeq({ dir: 1 })).gestos.map((x) => x[0]), ['ARRIBA']));
  test('sacudida hacia abajo', () => eq(runShake(shakeSeq({ dir: -1 })).gestos.map((x) => x[0]), ['ABAJO']));
  test('golpe demasiado rápido (<100 ms) no es sacudida', () => eq(runShake(shakeSeq({ pushMs: 48 })).gestos, []));
  test('empujón largo (>300 ms sin frenar) no es sacudida', () => eq(runShake(shakeSeq({ pushMs: 400 })).gestos, []));
  test('por debajo del umbral (4 m/s²) no cuenta', () => eq(runShake(shakeSeq({ peak: 4 })).gestos, []));
  test('bloqueo 800 ms: una segunda sacudida inmediata se ignora; después sí cuenta', () => {
    const a = shakeSeq({ dir: 1 });
    const b = shakeSeq({ dir: 1, t0: 400 });
    const c = shakeSeq({ dir: -1, t0: 1400 });
    eq(runShake([...a, ...b, { av: 0, t: 1000 }, ...c]).gestos.map((x) => x[0]), ['ARRIBA', 'ABAJO']);
  });
  test('dato null durante la fase 1 la cancela', () => {
    const seq = shakeSeq({ dir: 1 }); seq.splice(4, 0, { av: null, t: 70 });
    eq(runShake(seq).gestos, []);
  });

  // ---------- árbitro ----------
  const N = { tipo: 'neutral' }, C = (k) => ({ tipo: 'comando', comando: k });
  const feed = (a, frames) => frames.flatMap(([f, t, extra = {}]) => a.update({ valid: true, orient: f, ...extra }, t));
  test('al iniciar exige neutral estable antes de mover', () => {
    const a = new SensorArbiter();
    eq(feed(a, [[C('AVANZAR'), 0], [C('AVANZAR'), 400]]), [], 'inclinado desde el inicio');
    feed(a, [[N, 500], [N, 800]]);
    eq(feed(a, [[C('AVANZAR'), 900], [C('AVANZAR'), 1200]]).map((x) => x.type + ':' + (x.key ?? '')), ['set:AVANZAR']);
  });
  const ready = () => { const a = new SensorArbiter(); feed(a, [[N, 0], [N, 300]]); return a; };
  test('estabilidad 250 ms y un solo envío por postura (sin ráfagas)', () => {
    const a = ready();
    const frames = Array.from({ length: 30 }, (_, i) => [C('AVANZAR'), 400 + i * 50]);
    eq(feed(a, frames).map((x) => x.type), ['set']);
  });
  test('volver a neutral → release (DETENER)', () => {
    const a = ready(); feed(a, [[C('AVANZAR'), 400], [C('AVANZAR'), 700]]);
    eq(feed(a, [[N, 800], [N, 1100]]).map((x) => x.type), ['release']);
  });
  test('conflicto con movimiento activo → STOP y exige neutral', () => {
    const a = ready(); feed(a, [[C('AVANZAR'), 400], [C('AVANZAR'), 700]]);
    const out = feed(a, [[{ tipo: 'conflicto' }, 750]]);
    eq(out.map((x) => [x.type, x.reason]), [['stop', 'conflicto de ejes']]);
    eq(a.needNeutral, true);
    eq(feed(a, [[C('AVANZAR'), 800], [C('AVANZAR'), 1100]]), [], 'no reanuda solo');
  });
  test('sensor sin datos 200 ms con movimiento activo → STOP', () => {
    const a = ready(); feed(a, [[C('GIRAR_DERECHA'), 400], [C('GIRAR_DERECHA'), 700]]);
    eq(a.update({ valid: false, orient: null }, 750), []);
    eq(a.update({ valid: false, orient: null }, 960).map((x) => [x.type, x.reason]), [['stop', 'sensor sin datos']]);
  });
  test('sacudida: suspende la inclinación, suelta lo activo y emite UNA acción', () => {
    const a = ready(); feed(a, [[C('AVANZAR'), 400], [C('AVANZAR'), 700]]);
    eq(a.update({ valid: true, orient: C('AVANZAR'), shakePhase: 'fase1' }, 720).map((x) => x.type), ['release']);
    eq(a.update({ valid: true, orient: C('AVANZAR'), shakePhase: 'fase1' }, 760), []);
    eq(a.update({ valid: true, orient: C('AVANZAR'), shakePhase: 'fase1', shakeGesto: 'ARRIBA', shakeKeys: { ARRIBA: 'SUBIR_BRAZO' } }, 800),
      [{ type: 'shake', key: 'SUBIR_BRAZO', gesto: 'ARRIBA' }]);
    eq(a.update({ valid: true, orient: C('AVANZAR'), shakePhase: 'lock' }, 900), []);
    eq(feed(a, [[C('AVANZAR'), 1700], [C('AVANZAR'), 2000]]), [], 'exige neutral tras la sacudida');
  });
  test('requireNeutral informa si había un movimiento activo', () => {
    const a = ready(); feed(a, [[C('AVANZAR'), 400], [C('AVANZAR'), 700]]);
    eq(a.requireNeutral(), true); eq(a.requireNeutral(), false);
  });

  // ---------- lector de sensores (navegador simulado) ----------
  const fakeWin = ({ secure = true, perm = 'granted', withPerm = true } = {}) => {
    const listeners = {};
    const C = withPerm ? { requestPermission: async () => perm } : function () {};
    return { listeners, isSecureContext: secure, DeviceOrientationEvent: C, DeviceMotionEvent: C, screen: { orientation: { angle: 90 } },
      addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener: (t) => { delete listeners[t]; } };
  };
  test('sin HTTPS: no arranca', async () => {
    const m = new SensorManager({ target: fakeWin({ secure: false }) });
    let msg = ''; try { await m.start(); } catch (e) { msg = e.message; }
    eq(msg.includes('HTTPS'), true);
  });
  test('permiso denegado: error claro y sin listeners', async () => {
    const w = fakeWin({ perm: 'denied' }); const m = new SensorManager({ target: w });
    let msg = ''; try { await m.start(); } catch (e) { msg = e.message; }
    eq(msg.includes('denegado'), true); eq(Object.keys(w.listeners), []);
  });
  test('permiso concedido: registra, normaliza null y retira al detener', async () => {
    const w = fakeWin(); const got = [];
    const m = new SensorManager({ target: w, onOrientation: (o) => got.push(o), onMotion: (x) => got.push(x), now: () => 123 });
    eq(await m.start(), { orientation: true, motion: true });
    w.listeners.deviceorientation({ alpha: null, beta: 40, gamma: NaN });
    w.listeners.devicemotion({ acceleration: null, accelerationIncludingGravity: { x: 0, y: 9.8, z: undefined }, rotationRate: null, interval: 16 });
    eq(got[0], { alpha: null, beta: 40, gamma: null, absolute: false, angle: 90, t: 123 });
    eq(got[1].acceleration, null); eq(got[1].accelerationIncludingGravity, { x: 0, y: 9.8, z: null });
    m.stop(); eq(Object.keys(w.listeners), []); eq(m.running, false);
  });
  test('Android (sin requestPermission): arranca directo', async () => {
    const w = fakeWin({ withPerm: false }); const m = new SensorManager({ target: w });
    eq(await m.start(), { orientation: true, motion: true });
    m.stop();
  });

  await Promise.all(pending);
  return results.slice();
}
