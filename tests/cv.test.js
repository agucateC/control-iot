/**
 * Pruebas unitarias del motor de gestos y del árbitro con landmarks SINTÉTICOS (sin cámara ni red).
 * Se ejecutan en el navegador: abre tests/cv-tests.html con un servidor local (python -m http.server).
 */
import { fingerStates, classifyHand, interpret, calibrate, rollDeg, personSide, DEFAULT_THRESHOLDS as T } from '../assets/js/cv/gestureEngine.js';
import { GestureArbiter } from '../assets/js/cv/gestureArbiter.js';

// ---------- mano sintética ----------
/** Dedo desde su MCP: 'ext' recto, 'curl' doblado hacia la palma, 'mid' a medias. dir = vector unitario del dedo (hacia arriba por defecto). */
function finger(mcp, state, dir = [0, -1]) {
  const [dx, dy] = dir, seg = [0.45, 0.3, 0.25];
  const pip = [mcp[0] + dx * seg[0], mcp[1] + dy * seg[0]];
  // rotación del resto del dedo respecto a la falange proximal: 0° recto, 150° doblado, 50° a medias
  const bend = { ext: 0, mid: 50, curl: 150 }[state] * Math.PI / 180;
  const rd = [dx * Math.cos(bend) - dy * Math.sin(bend), dx * Math.sin(bend) + dy * Math.cos(bend)];
  const dip = [pip[0] + rd[0] * seg[1], pip[1] + rd[1] * seg[1]];
  const tip = [dip[0] + rd[0] * seg[2], dip[1] + rd[1] * seg[2]];
  return [mcp, pip, dip, tip];
}

/**
 * Construye 21 landmarks en coordenadas de la PERSONA (x a su derecha, y hacia abajo) y los pasa a la imagen
 * de la cámara frontal SIN espejo (x invertida), como los entrega MediaPipe.
 */
export function hand({ side = 'left', roll = 0, f = {}, indexDir = [0, -1], ok = false, cx, cy = 0.55, scale = 0.12 } = {}) {
  const st = { index: 'ext', middle: 'ext', ring: 'ext', pinky: 'ext', ...f };
  const mcps = { index: [-0.32, -0.95], middle: [0, -1], ring: [0.27, -0.95], pinky: [0.5, -0.85] };
  const pts = [[0, 0], [-0.3, -0.2], [-0.5, -0.4], [-0.65, -0.55], [-0.8, -0.7]];       // muñeca + pulgar
  for (const name of ['index', 'middle', 'ring', 'pinky']) pts.push(...finger(mcps[name], st[name], name === 'index' ? indexDir : [0, -1]));
  if (ok) { const t = pts[8]; pts[4] = [t[0] - 0.05, t[1] + 0.05]; pts[3] = [t[0] - 0.25, t[1] + 0.25]; }   // pulgar tocando el índice
  const a = roll * Math.PI / 180;                                                          // + = inclinada hacia SU derecha
  cx ??= side === 'left' ? 0.68 : 0.32;                                                     // sin espejo: su izquierda sale a la derecha
  const landmarks = pts.map(([x, y]) => {
    const rx = x * Math.cos(a) - y * Math.sin(a), ry = x * Math.sin(a) + y * Math.cos(a);
    return { x: cx - rx * scale, y: cy + ry * scale, z: 0 };
  });
  return { landmarks, handedness: side === 'left' ? 'Right' : 'Left', score: 0.99 };       // MediaPipe supone espejo → etiqueta invertida
}

// ---------- mini framework ----------
const results = [];
const test = (name, fn) => { try { fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, error: e.message }); } };
const eq = (a, b, msg = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} esperado ${JSON.stringify(b)}, obtenido ${JSON.stringify(a)}`); };
const near = (a, b, tol, msg = '') => { if (Math.abs(a - b) > tol) throw new Error(`${msg} esperado ≈${b}, obtenido ${a.toFixed(2)}`); };
const g = (h, side, opts = {}) => classifyHand(h.landmarks, side, opts).gesto;
const CAL = { swap: true, neutral: { left: 0, right: 0 } };
const frame = (...hands) => interpret(hands, { calib: CAL });

export function run() {
  results.length = 0;

  // Geometría
  test('dedos extendidos / doblados / a medias', () => {
    eq(fingerStates(hand().landmarks), { index: 'ext', middle: 'ext', ring: 'ext', pinky: 'ext' });
    eq(fingerStates(hand({ f: { index: 'curl', middle: 'curl', ring: 'curl', pinky: 'curl' } }).landmarks), { index: 'curl', middle: 'curl', ring: 'curl', pinky: 'curl' });
    eq(fingerStates(hand({ f: { middle: 'mid' } }).landmarks).middle, 'mid');
  });
  test('inclinación 0→9 desde el punto de vista de la persona', () => {
    near(rollDeg(hand({ roll: 0 }).landmarks), 0, 0.5);
    near(rollDeg(hand({ roll: 30 }).landmarks), 30, 0.5, 'derecha');
    near(rollDeg(hand({ roll: -30 }).landmarks), -30, 0.5, 'izquierda');
  });
  test('relación de aspecto 4:3 no altera la inclinación', () => {
    const h = hand({ roll: 30 });
    const lm = h.landmarks.map((p) => ({ ...p, x: 0.5 + (p.x - 0.5) * 0.75 }));          // x normalizado a un ancho 4/3 mayor
    near(rollDeg(lm, 4 / 3), 30, 0.5);
  });
  test('lateralidad: MediaPipe supone espejo (swap por defecto)', () => {
    eq(personSide('Right', true), 'left'); eq(personSide('Left', true), 'right'); eq(personSide('Left', false), 'left');
  });

  // Mano izquierda: desplazamiento
  test('izq. abierta y derecha → ADELANTE', () => eq(g(hand(), 'left'), 'ADELANTE'));
  test('izq. inclinada 30° a su derecha → DERECHA', () => eq(g(hand({ roll: 30 }), 'left'), 'DERECHA'));
  test('izq. inclinada 30° a su izquierda → IZQUIERDA', () => eq(g(hand({ roll: -30 }), 'left'), 'IZQUIERDA'));
  test('zona muerta: 20° sin giro previo → ADELANTE', () => eq(g(hand({ roll: 20 }), 'left'), 'ADELANTE'));
  test('histéresis: 20° girando → sigue DERECHA; 10° → ADELANTE', () => {
    eq(g(hand({ roll: 20 }), 'left', { prev: 'DERECHA' }), 'DERECHA');
    eq(g(hand({ roll: 10 }), 'left', { prev: 'DERECHA' }), 'ADELANTE');
  });
  test('neutral calibrado: 25° de base cuentan como 0', () => eq(g(hand({ roll: 25 }), 'left', { neutralRoll: 25 }), 'ADELANTE'));
  test('izq. «V» → ATRAS', () => eq(g(hand({ f: { ring: 'curl', pinky: 'curl' } }), 'left'), 'ATRAS'));
  test('puño → PUNO', () => eq(g(hand({ f: { index: 'curl', middle: 'curl', ring: 'curl', pinky: 'curl' } }), 'left'), 'PUNO'));
  test('mano invertida (180°) no es ADELANTE: gira', () => { const r = g(hand({ roll: 175 }), 'left'); if (r === 'ADELANTE') throw new Error(r); });

  // Mano derecha: mecanismos
  const pointing = (dir) => hand({ side: 'right', f: { middle: 'curl', ring: 'curl', pinky: 'curl' }, indexDir: dir });
  test('der. índice arriba → INDICE_ARRIBA', () => eq(g(pointing([0, -1]), 'right'), 'INDICE_ARRIBA'));
  test('der. índice abajo → INDICE_ABAJO', () => eq(g(pointing([0, 1]), 'right'), 'INDICE_ABAJO'));
  test('der. índice horizontal → OTRO (sin comando)', () => eq(g(pointing([1, 0]), 'right'), 'OTRO'));
  test('der. «OK» → OK', () => eq(g(hand({ side: 'right', ok: true, f: { index: 'mid' } }), 'right'), 'OK'));
  test('der. abierta → ABIERTA', () => eq(g(hand({ side: 'right' }), 'right'), 'ABIERTA'));

  // Ambas manos
  const fist = (side) => hand({ side, f: { index: 'curl', middle: 'curl', ring: 'curl', pinky: 'curl' } });
  test('ambos puños → stop', () => eq(frame(fist('left'), fist('right')).tipo, 'stop'));
  test('sin manos → perdida', () => eq(frame().tipo, 'perdida'));
  test('izq. adelante + der. abierta → AVANZAR', () => { const r = frame(hand(), hand({ side: 'right' })); eq([r.tipo, r.comando], ['comando', 'AVANZAR']); });
  test('solo der. índice arriba → SUBIR_BRAZO', () => eq(frame(pointing([0, -1])).comando, 'SUBIR_BRAZO'));
  test('izq. adelante + der. índice arriba → conflicto', () => eq(frame(hand(), pointing([0, -1])).tipo, 'conflicto'));
  test('dedo a medias sin comando → ambiguo', () => eq(frame(hand({ side: 'right', f: { middle: 'mid', ring: 'curl', pinky: 'curl', index: 'curl' } })).tipo, 'ambiguo'));
  test('izq. puño solo → neutral (sin movimiento)', () => eq(frame(fist('left')).tipo, 'neutral'));

  // Calibración
  test('calibra con ambas manos abiertas', () => { const r = calibrate([hand(), hand({ side: 'right' })]); eq([r.ok, r.swap], [true, true]); });
  test('calibración corrige lateralidad si las etiquetas vienen al revés', () => {
    const L = hand(), R = hand({ side: 'right' });
    const r = calibrate([{ ...L, handedness: 'Left' }, { ...R, handedness: 'Right' }]);
    eq([r.ok, r.swap], [true, false]);
  });
  test('calibración rechaza una sola mano o manos cerradas', () => {
    eq(calibrate([hand()]).ok, false);
    eq(calibrate([fist('left'), hand({ side: 'right' })]).ok, false);
  });
  test('calibración rechaza manos muy inclinadas', () => eq(calibrate([hand({ roll: 45 }), hand({ side: 'right' })]).ok, false));

  // Árbitro (tiempo simulado)
  const C = (comando) => ({ tipo: 'comando', comando });
  const feed = (arb, items) => items.flatMap(([f, t]) => arb.update(f, t).map((a) => ({ ...a, t })));
  test('estable 250 ms antes de enviar; sin ráfagas', () => {
    const a = new GestureArbiter();
    const out = feed(a, Array.from({ length: 100 }, (_, i) => [C('AVANZAR'), i * 33]));
    eq(out.map((x) => [x.type, x.key, x.t]), [['set', 'AVANZAR', 264]]);
  });
  test('cambio de dirección: un set nuevo tras 250 ms', () => {
    const a = new GestureArbiter();
    feed(a, [[C('AVANZAR'), 0], [C('AVANZAR'), 300]]);
    const out = feed(a, [[C('GIRAR_DERECHA'), 400], [C('GIRAR_DERECHA'), 600], [C('GIRAR_DERECHA'), 660]]);
    eq(out.map((x) => [x.type, x.key]), [['set', 'GIRAR_DERECHA']]);
  });
  test('gesto inestable (parpadeo) no se envía', () => {
    const a = new GestureArbiter();
    const out = feed(a, Array.from({ length: 30 }, (_, i) => [C(i % 2 ? 'AVANZAR' : 'GIRAR_DERECHA'), i * 40]));
    eq(out, []);
  });
  test('mano perdida: nada a los 150 ms, DETENER a los 200 ms', () => {
    const a = new GestureArbiter();
    feed(a, [[C('AVANZAR'), 0], [C('AVANZAR'), 300]]);
    eq(feed(a, [[{ tipo: 'perdida' }, 400], [{ tipo: 'perdida' }, 550]]), []);
    eq(feed(a, [[{ tipo: 'perdida' }, 600]]).map((x) => [x.type, x.reason]), [['stop', 'mano perdida']]);
    eq(feed(a, [[{ tipo: 'perdida' }, 700]]), [], 'no repite');
  });
  test('ambigüedad sin movimiento activo no envía nada', () => eq(feed(new GestureArbiter(), [[{ tipo: 'ambiguo' }, 0], [{ tipo: 'ambiguo' }, 500]]), []));
  test('ambos puños: DETENER inmediato y una sola vez', () => {
    const a = new GestureArbiter();
    const out = feed(a, [[{ tipo: 'stop' }, 0], [{ tipo: 'stop' }, 30], [{ tipo: 'stop' }, 60]]);
    eq(out.map((x) => [x.type, x.t]), [['stop', 0]]);
  });
  test('conflicto con movimiento activo → DETENER', () => {
    const a = new GestureArbiter();
    feed(a, [[C('AVANZAR'), 0], [C('AVANZAR'), 300]]);
    eq(feed(a, [[{ tipo: 'conflicto' }, 330]]).map((x) => x.type), ['stop']);
    eq(a.active, null);
  });
  test('neutral estable → soltar (release)', () => {
    const a = new GestureArbiter();
    feed(a, [[C('AVANZAR'), 0], [C('AVANZAR'), 300]]);
    eq(feed(a, [[{ tipo: 'neutral' }, 400], [{ tipo: 'neutral' }, 700]]).map((x) => x.type), ['release']);
  });
  test('SONIDO es puntual: una vez por gesto', () => {
    const a = new GestureArbiter();
    eq(feed(a, Array.from({ length: 20 }, (_, i) => [C('SONIDO'), i * 50])).map((x) => x.type), ['pulse']);
    feed(a, [[{ tipo: 'neutral' }, 1100], [{ tipo: 'neutral' }, 1400]]);
    eq(feed(a, [[C('SONIDO'), 1500], [C('SONIDO'), 1800]]).map((x) => x.type), ['pulse'], 'tras cambiar de gesto');
  });
  test('reset (cámara cerrada) informa si había movimiento y no reproduce nada', () => {
    const a = new GestureArbiter();
    feed(a, [[C('AVANZAR'), 0], [C('AVANZAR'), 300]]);
    eq(a.reset(), true); eq(a.active, null);
    eq(feed(a, [[C('AVANZAR'), 310]]), [], 'exige estabilidad otra vez');
  });

  return results.slice();
}

export { T };
