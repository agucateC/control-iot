/**
 * 5.2 Motor de SACUDIDAS verticales (funciones puras: sin DOM, sin red; el tiempo llega en cada muestra).
 *
 * DeviceMotionEvent entrega ACELERACIÓN en m/s² en ejes del teléfono:
 *   acceleration                  sin gravedad (lineal); puede ser null
 *   accelerationIncludingGravity  con gravedad; en reposo mide ≈ 9.81 m/s² apuntando hacia ARRIBA
 *   rotationRate                  velocidad angular en grados/s (aquí solo se muestra)
 *
 * Se proyecta la aceleración lineal al eje VERTICAL del mundo (no al del teléfono) y se reconoce:
 *   1) primera fase: |a_v| ≥ UMBRAL (arriba si a_v > 0)
 *   2) frenado contrario: signo opuesto y |a_v| ≥ UMBRAL·BRAKE_RATIO, entre WIN_MIN_MS y WIN_MAX_MS después
 * Al reconocerlo se bloquea LOCK_MS: el frenado y los rebotes NO cuentan como otra orden.
 */

export const G0 = 9.80665;

export const DEFAULT_SHAKE = Object.freeze({
  THRESHOLD: 5,           // m/s²
  BRAKE_RATIO: 0.6,       // el frenado puede ser algo más suave que el impulso
  WIN_MIN_MS: 100,
  WIN_MAX_MS: 300,
  LOCK_MS: 800,
  GRAVITY_K: 0.1,         // filtro paso bajas para estimar la gravedad cuando acceleration es null
  GRAVITY_TOL: 1.5,       // |g estimada − 9.81| debe quedar dentro de esto (m/s²) para confiar en ella
  GRAVITY_SETTLE: 20,     // muestras mínimas antes de usar la estimación
});

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const vec = (o) => (o && finite(o.x) && finite(o.y) && finite(o.z) ? [o.x, o.y, o.z] : null);
const norm = (v) => Math.hypot(v[0], v[1], v[2]);

/**
 * Vector «arriba» del mundo expresado en ejes del teléfono, a partir de beta y gamma (grados).
 * Plano sobre la mesa → (0,0,1); de pie frente a la cara → (0,1,0).
 */
export function upFromOrientation(beta, gamma) {
  if (!finite(beta) || !finite(gamma)) return null;
  const b = beta * Math.PI / 180, g = gamma * Math.PI / 180;
  return [-Math.cos(b) * Math.sin(g), Math.sin(b), Math.cos(b) * Math.cos(g)];
}

/** Estimación de la gravedad (paso bajas) a partir de accelerationIncludingGravity. */
export function updateGravity(prev, aig, k = DEFAULT_SHAKE.GRAVITY_K) {
  const v = vec(aig);
  if (!v) return prev;
  if (!prev) return { v, n: 1 };
  return { v: prev.v.map((p, i) => p + k * (v[i] - p)), n: prev.n + 1 };
}

export function gravityValid(g, cfg = DEFAULT_SHAKE) {
  return Boolean(g) && g.n >= cfg.GRAVITY_SETTLE && Math.abs(norm(g.v) - G0) <= cfg.GRAVITY_TOL;
}

/**
 * Aceleración VERTICAL del mundo (m/s², + = hacia arriba) de una muestra devicemotion.
 * Prefiere `acceleration` (sin gravedad) + orientación válida; si es null usa aig − gravedad estimada (si es fiable).
 * @returns { av: number|null, fuente: 'lineal'|'estimada'|null }
 */
export function verticalAccel(m, { orientation = null, gravity = null, cfg = DEFAULT_SHAKE } = {}) {
  const lin = vec(m?.acceleration);
  if (lin) {
    const up = orientation ? upFromOrientation(orientation.beta, orientation.gamma) : null;
    if (up) return { av: lin[0] * up[0] + lin[1] * up[1] + lin[2] * up[2], fuente: 'lineal' };
  }
  const aig = vec(m?.accelerationIncludingGravity);
  if (aig && gravityValid(gravity, cfg)) {
    const n = norm(gravity.v), up = gravity.v.map((x) => x / n);
    const a = aig.map((x, i) => x - gravity.v[i]);
    return { av: a[0] * up[0] + a[1] * up[1] + a[2] * up[2], fuente: 'estimada' };
  }
  return { av: null, fuente: null };
}

export const initialShake = () => Object.freeze({ phase: 'idle', dir: 0, t0: 0, until: 0 });

/**
 * Un paso de la máquina de estados. Pura: devuelve el estado nuevo y, si se reconoció, el gesto.
 * @param s  estado anterior (initialShake())
 * @param x  { av, t }  aceleración vertical (m/s²) y tiempo monotónico (ms)
 * @returns { state, gesto: 'ARRIBA'|'ABAJO'|null }
 */
export function stepShake(s, { av, t }, cfg = DEFAULT_SHAKE) {
  const TH = cfg.THRESHOLD;
  if (!finite(av)) return { state: s.phase === 'lock' ? s : initialShake(), gesto: null };     // dato inválido: se cancela la fase 1

  if (s.phase === 'lock') {
    if (t < s.until) return { state: s, gesto: null };
    s = { phase: 'settle', dir: 0, t0: 0, until: 0 };
  }
  if (s.phase === 'settle') {                                   // espera a que el teléfono se calme antes de escuchar otra vez
    if (Math.abs(av) < TH * 0.5) return { state: initialShake(), gesto: null };
    return { state: s, gesto: null };
  }
  if (s.phase === 'idle') {
    if (Math.abs(av) >= TH) return { state: { phase: 'fase1', dir: Math.sign(av), t0: t, until: 0 }, gesto: null };
    return { state: s, gesto: null };
  }
  // fase1: se espera el frenado contrario dentro de la ventana
  const el = t - s.t0;
  if (el > cfg.WIN_MAX_MS) return { state: { phase: 'settle', dir: 0, t0: 0, until: 0 }, gesto: null };   // empujón largo: no es sacudida
  if (Math.sign(av) === -s.dir && Math.abs(av) >= TH * cfg.BRAKE_RATIO) {
    if (el < cfg.WIN_MIN_MS) return { state: { phase: 'settle', dir: 0, t0: 0, until: 0 }, gesto: null }; // demasiado rápido: golpe/ruido
    return { state: { phase: 'lock', dir: 0, t0: 0, until: t + cfg.LOCK_MS }, gesto: s.dir > 0 ? 'ARRIBA' : 'ABAJO' };
  }
  return { state: s, gesto: null };
}
