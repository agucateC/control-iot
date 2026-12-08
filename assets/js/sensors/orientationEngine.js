/**
 * 5.2 Motor de ORIENTACIÓN (funciones puras: sin DOM, sin red, sin reloj; todo llega como parámetro).
 *
 * DeviceOrientationEvent entrega ángulos en GRADOS (marco Z-X'-Y'):
 *   alpha (eje Z, 0…360)  · beta (eje X, −180…180)  · gamma (eje Y, −90…90)
 * Aquí se convierten a tres ángulos RELATIVOS a la postura neutral que el usuario calibra:
 *   pitch  inclinación hacia delante/atrás   → AVANZAR / RETROCEDER
 *   roll   inclinación lateral               → giro de orugas izq./der.
 *   yaw    rotación horizontal (alpha)       → giro de cabina (solo si el catálogo tiene ese comando)
 * Los signos se verifican con el teléfono real y se ajustan en CONFIG.SENSORS.SIGNS.
 */

export const DEFAULT_ORIENTATION = Object.freeze({
  DEAD_TRACK_DEG: 10,     // zona muerta de avance/retroceso y orugas
  DEAD_CABIN_DEG: 15,     // zona muerta de la cabina
  HYST_DEG: 4,            // histéresis: para soltar hay que bajar de (zona muerta − HYST)
  DOMINANCE: 1.6,         // con dos ejes activos, uno debe superar al otro por este factor; si no, conflicto
  MAX_TILT_DEG: 70,       // más que esto = postura no válida (teléfono volteado, caído…)
  FILTER_K: 0.25,         // filtro exponencial (0 = no cambia, 1 = sin filtro)
  SIGNS: Object.freeze({ pitch: -1, roll: 1, yaw: 1 }),
});

/** Diferencia circular normalizada a [−180, 180). Cruza 359°/0° sin saltos. */
export function wrap180(deg) {
  return ((((deg + 180) % 360) + 360) % 360) - 180;
}

/** Media circular de ángulos (grados). */
export function circularMean(angles) {
  let s = 0, c = 0;
  for (const a of angles) { s += Math.sin(a * Math.PI / 180); c += Math.cos(a * Math.PI / 180); }
  return ((Math.atan2(s, c) * 180 / Math.PI) + 360) % 360;
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** ¿La muestra sirve? alpha puede faltar (sin magnetómetro): entonces solo se desactiva la cabina. */
export function isValidOrientation(o) {
  return Boolean(o) && finite(o.beta) && finite(o.gamma);
}

/**
 * Ejes de la PANTALLA a partir de beta/gamma y el ángulo de la pantalla (screen.orientation.angle).
 * Así «hacia delante» sigue siendo hacia delante aunque el teléfono esté en horizontal.
 */
export function screenAxes(beta, gamma, angle = 0) {
  switch (((Math.round(angle / 90) * 90) % 360 + 360) % 360) {
    case 90: return { pitch: -gamma, roll: beta };        // horizontal, parte superior del teléfono a la izquierda
    case 180: return { pitch: -beta, roll: -gamma };
    case 270: return { pitch: gamma, roll: -beta };
    default: return { pitch: beta, roll: gamma };
  }
}

/** Filtro exponencial; yaw se filtra sobre la diferencia circular para no saltar en 359°/0°. */
export function smooth(prev, next, k = DEFAULT_ORIENTATION.FILTER_K) {
  if (!prev) return { ...next };
  const out = { pitch: prev.pitch + k * (next.pitch - prev.pitch), roll: prev.roll + k * (next.roll - prev.roll), yaw: null };
  if (finite(next.yaw) && finite(prev.yaw)) out.yaw = (prev.yaw + k * wrap180(next.yaw - prev.yaw) + 360) % 360;
  else out.yaw = finite(next.yaw) ? next.yaw : null;
  return out;
}

/** Muestra cruda → ejes absolutos de pantalla { pitch, roll, yaw }. */
export function toAxes(o) {
  const { pitch, roll } = screenAxes(o.beta, o.gamma, o.angle ?? 0);
  return { pitch, roll, yaw: finite(o.alpha) ? ((o.alpha % 360) + 360) % 360 : null };
}

/**
 * Calibración: muestras (ya en ejes) tomadas con el teléfono quieto en una postura cómoda.
 * @returns { ok, neutral?: {pitch, roll, yaw}, motivo? }
 */
export function calibrateOrientation(samples, { maxSpreadDeg = 3, maxYawSpreadDeg = 5, minSamples = 5 } = {}) {
  if (!samples || samples.length < minSamples) return { ok: false, motivo: 'faltan lecturas del sensor' };
  const spread = (k) => Math.max(...samples.map((s) => s[k])) - Math.min(...samples.map((s) => s[k]));
  if (spread('pitch') > maxSpreadDeg || spread('roll') > maxSpreadDeg) return { ok: false, motivo: 'mantén el teléfono quieto' };
  const yaws = samples.map((s) => s.yaw).filter(finite);
  let yaw = null;
  if (yaws.length === samples.length) {
    yaw = circularMean(yaws);
    if (Math.max(...yaws.map((y) => Math.abs(wrap180(y - yaw)))) * 2 > maxYawSpreadDeg) return { ok: false, motivo: 'no gires el teléfono mientras calibras' };
  }
  const mean = (k) => samples.reduce((a, s) => a + s[k], 0) / samples.length;
  return { ok: true, neutral: { pitch: mean('pitch'), roll: mean('roll'), yaw } };
}

/** Diferencias relativas a la neutral, ya con los signos configurados (+pitch = adelante, +roll = derecha, +yaw = izquierda). */
export function relative(axes, neutral, signs = DEFAULT_ORIENTATION.SIGNS) {
  return {
    pitch: signs.pitch * (axes.pitch - neutral.pitch),
    roll: signs.roll * wrap180(axes.roll - neutral.roll),
    yaw: finite(axes.yaw) && finite(neutral.yaw) ? signs.yaw * wrap180(axes.yaw - neutral.yaw) : null,
  };
}

/**
 * Interpreta la postura relativa y devuelve un CANDIDATO de comando (el arbitraje temporal va aparte).
 * @param d      { pitch, roll, yaw } relativos (grados)
 * @param keys   claves del catálogo { forward, back, left, right, cabinLeft, cabinRight } (las que no existen = null)
 * @param prev   eje activo anterior { axis, dir } para la histéresis (o null)
 * @returns { tipo: 'comando'|'neutral'|'conflicto'|'invalido', comando?, axis?, dir?, nota? }
 */
export function interpretOrientation(d, { keys = {}, prev = null, t = DEFAULT_ORIENTATION } = {}) {
  if (!d || !finite(d.pitch) || !finite(d.roll)) return { tipo: 'invalido', nota: 'lectura no válida' };
  if (Math.abs(d.pitch) > t.MAX_TILT_DEG || Math.abs(d.roll) > t.MAX_TILT_DEG) return { tipo: 'invalido', nota: 'inclinación fuera de rango' };

  const axes = [
    { axis: 'pitch', v: d.pitch, dead: t.DEAD_TRACK_DEG, pos: keys.forward, neg: keys.back },
    { axis: 'roll', v: d.roll, dead: t.DEAD_TRACK_DEG, pos: keys.right, neg: keys.left },
  ];
  if (finite(d.yaw)) axes.push({ axis: 'yaw', v: d.yaw, dead: t.DEAD_CABIN_DEG, pos: keys.cabinLeft, neg: keys.cabinRight });

  const active = [];
  for (const a of axes) {
    const dir = a.v >= 0 ? 1 : -1;
    const held = prev && prev.axis === a.axis && prev.dir === dir;
    const on = Math.abs(a.v) >= (held ? a.dead - t.HYST_DEG : a.dead);
    if (on) active.push({ ...a, dir, excess: Math.abs(a.v) / a.dead });
  }
  if (!active.length) return { tipo: 'neutral' };
  active.sort((x, y) => y.excess - x.excess);
  if (active.length > 1 && active[0].excess < active[1].excess * t.DOMINANCE) {
    return { tipo: 'conflicto', nota: `${active[0].axis} y ${active[1].axis} a la vez` };
  }
  const w = active[0];
  const comando = w.dir > 0 ? w.pos : w.neg;
  if (!comando) return { tipo: 'neutral', axis: w.axis, dir: w.dir, nota: 'sin comando en el catálogo' };
  return { tipo: 'comando', comando, axis: w.axis, dir: w.dir };
}
