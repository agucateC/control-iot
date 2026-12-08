/**
 * Motor de gestos (5.1) — FUNCIONES PURAS: sin DOM, sin red, sin reloj.
 * Entrada: landmarks de MediaPipe Hand Landmarker (21 puntos por mano, x/y normalizados 0–1, z relativo a la muñeca),
 * lateralidad, calibración y umbrales. Salida: gesto por mano y un candidato de comando (aún sin filtro temporal).
 *
 * Puntos: 0 muñeca · 1–4 pulgar · 5–8 índice · 9–12 medio · 13–16 anular · 17–20 meñique.
 * Tamaño de palma = distancia 0→9 (muñeca → nudillo del medio); todas las distancias se normalizan con ella.
 */

export const LM = Object.freeze({ WRIST: 0, THUMB_TIP: 4, INDEX_MCP: 5, INDEX_TIP: 8, MIDDLE_MCP: 9 });
/** [MCP, PIP, TIP] de cada dedo largo. */
const FINGERS = Object.freeze({ index: [5, 6, 8], middle: [9, 10, 12], ring: [13, 14, 16], pinky: [17, 18, 20] });

/** Umbrales iniciales (ajustables desde config). */
export const DEFAULT_THRESHOLDS = Object.freeze({
  EXTENDED_DEG: 155,   // ángulo en la articulación PIP: ≥ extendido
  CURLED_DEG: 115,     // ≤ doblado; entre ambos = dudoso (ambiguo)
  TILT_ON_DEG: 25,     // inclinación para empezar a girar (desde la posición neutral calibrada)
  TILT_OFF_DEG: 15,    // histéresis: deja de girar por debajo de esto
  PINCH_ON: 0.28,      // distancia pulgar–índice / palma para «OK» (sonido)
  POINT_UP_DEG: 50,    // índice a menos de esto de la vertical = arriba; a más de 180-esto = abajo
});

/** Comandos de cada mano (códigos del catálogo de la API). */
export const LEFT_MAP = Object.freeze({ ADELANTE: 'AVANZAR', ATRAS: 'RETROCEDER', IZQUIERDA: 'GIRAR_IZQUIERDA', DERECHA: 'GIRAR_DERECHA' });
export const RIGHT_MAP = Object.freeze({ INDICE_ARRIBA: 'SUBIR_BRAZO', INDICE_ABAJO: 'BAJAR_BRAZO', OK: 'SONIDO' });

// ---------- geometría ----------
const sub = (a, b, k) => ({ x: (a.x - b.x) * k, y: a.y - b.y, z: (a.z - b.z) * k });
const len = (v) => Math.hypot(v.x, v.y, v.z);
/** Distancia corrigiendo la relación de aspecto (x viene normalizado al ancho, y al alto). */
export const dist = (a, b, aspect = 1) => len(sub(a, b, aspect));
export const palmSize = (lm, aspect = 1) => dist(lm[LM.WRIST], lm[LM.MIDDLE_MCP], aspect);

/** Ángulo (grados) en el vértice b del triángulo a-b-c, en 3D. */
export function angleAt(a, b, c, aspect = 1) {
  const u = sub(a, b, aspect), v = sub(c, b, aspect);
  const d = len(u) * len(v);
  if (!d) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y + u.z * v.z) / d))) * 180) / Math.PI;
}

/**
 * Inclinación del vector muñeca→medio (0→9) respecto a la vertical, DESDE EL PUNTO DE VISTA DE LA PERSONA:
 * positivo = la mano se inclina hacia SU derecha. La cámara frontal no viene en espejo, por eso se invierte x.
 */
export function rollDeg(lm, aspect = 1) {
  const dx = (lm[LM.MIDDLE_MCP].x - lm[LM.WRIST].x) * aspect, dy = lm[LM.MIDDLE_MCP].y - lm[LM.WRIST].y;
  return (Math.atan2(-dx, -dy) * 180) / Math.PI;
}

/** Ángulo del índice (5→8) respecto a la vertical hacia arriba: 0 = arriba, 180 = abajo. */
export function indexFromUpDeg(lm, aspect = 1) {
  const dx = (lm[LM.INDEX_TIP].x - lm[LM.INDEX_MCP].x) * aspect, dy = lm[LM.INDEX_TIP].y - lm[LM.INDEX_MCP].y;
  return Math.abs((Math.atan2(dx, -dy) * 180) / Math.PI);
}

/** Estado de cada dedo largo: 'ext' | 'curl' | 'mid' (dudoso). */
export function fingerStates(lm, aspect = 1, t = DEFAULT_THRESHOLDS) {
  const out = {};
  for (const [name, [mcp, pip, tip]] of Object.entries(FINGERS)) {
    const a = angleAt(lm[mcp], lm[pip], lm[tip], aspect);
    out[name] = a >= t.EXTENDED_DEG ? 'ext' : a <= t.CURLED_DEG ? 'curl' : 'mid';
  }
  return out;
}

const is = (f, pattern) => Object.entries(pattern).every(([k, v]) => f[k] === v);

// ---------- gesto por mano ----------
/**
 * Gesto de una mano. `prev` es el gesto anterior de esa mano (para la histéresis de inclinación).
 * Devuelve { gesto, ambiguo, roll, pinch, dedos }.
 *  Izquierda: PUNO · ABIERTA (ADELANTE) · IZQUIERDA/DERECHA (abierta e inclinada) · ATRAS (índice+medio, «V»)
 *  Derecha:   PUNO · ABIERTA · INDICE_ARRIBA · INDICE_ABAJO · OK (pulgar con índice, demás extendidos)
 */
export function classifyHand(lm, side, { aspect = 1, neutralRoll = 0, prev = null, t = DEFAULT_THRESHOLDS } = {}) {
  const f = fingerStates(lm, aspect, t);
  const palm = palmSize(lm, aspect) || 1e-6;
  const pinch = dist(lm[LM.THUMB_TIP], lm[LM.INDEX_TIP], aspect) / palm;
  const roll = rollDeg(lm, aspect) - neutralRoll;
  const base = { roll, pinch, dedos: f };
  const curled = Object.values(f).every((s) => s === 'curl');
  const open = Object.values(f).every((s) => s === 'ext');
  if (curled) return { ...base, gesto: 'PUNO', ambiguo: false };

  if (side === 'left') {
    if (open) {
      const turning = prev === 'IZQUIERDA' || prev === 'DERECHA';
      const lim = turning ? t.TILT_OFF_DEG : t.TILT_ON_DEG;
      if (roll >= lim) return { ...base, gesto: 'DERECHA', ambiguo: false };
      if (roll <= -lim) return { ...base, gesto: 'IZQUIERDA', ambiguo: false };
      return { ...base, gesto: 'ADELANTE', ambiguo: false };
    }
    if (is(f, { index: 'ext', middle: 'ext', ring: 'curl', pinky: 'curl' })) return { ...base, gesto: 'ATRAS', ambiguo: false };
  } else {
    if (pinch <= t.PINCH_ON && f.middle === 'ext' && f.ring === 'ext' && f.pinky === 'ext') return { ...base, gesto: 'OK', ambiguo: false };
    if (open) return { ...base, gesto: 'ABIERTA', ambiguo: false };
    if (is(f, { index: 'ext', middle: 'curl', ring: 'curl', pinky: 'curl' })) {
      const up = indexFromUpDeg(lm, aspect);
      if (up <= t.POINT_UP_DEG) return { ...base, gesto: 'INDICE_ARRIBA', ambiguo: false };
      if (up >= 180 - t.POINT_UP_DEG) return { ...base, gesto: 'INDICE_ABAJO', ambiguo: false };
    }
  }
  // Un dedo «a medias» = ambiguo (cuenta para la detención por ambigüedad); otra forma limpia = sin comando.
  return { ...base, gesto: 'OTRO', ambiguo: Object.values(f).includes('mid') };
}

// ---------- lateralidad ----------
/**
 * MediaPipe etiqueta la lateralidad suponiendo imagen en espejo; la cámara frontal NO viene en espejo,
 * así que por defecto se invierte (swap = true). La calibración lo verifica con la posición de las manos.
 * @param handedness 'Left' | 'Right' (etiqueta de MediaPipe)  @returns 'left' | 'right' (mano real de la persona)
 */
export const personSide = (handedness, swap = true) => {
  const left = handedness === 'Left';
  return (swap ? !left : left) ? 'left' : 'right';
};

/**
 * Calibración con ambas manos abiertas y verticales.
 * La mano izquierda real aparece a la DERECHA de la imagen sin espejo (x mayor): si no es así, se corrige el swap.
 * @param hands [{ landmarks, handedness }] (exactamente 2)
 * @returns { ok, swap, neutral: {left, right}, palm: {left, right}, motivo }
 */
export function calibrate(hands, { aspect = 1, swap = true, t = DEFAULT_THRESHOLDS } = {}) {
  if (!Array.isArray(hands) || hands.length !== 2) return { ok: false, motivo: 'Muestra las DOS manos abiertas.' };
  const [a, b] = hands;
  if (a.handedness === b.handedness) return { ok: false, motivo: 'No se distinguen las dos manos; sepáralas un poco.' };
  for (const h of hands) {
    const f = fingerStates(h.landmarks, aspect, t);
    if (!Object.values(f).every((s) => s === 'ext')) return { ok: false, motivo: 'Abre bien las dos manos (dedos extendidos).' };
  }
  const meanX = (h) => h.landmarks.reduce((s, p) => s + p.x, 0) / h.landmarks.length;
  const sideA = personSide(a.handedness, swap);
  const aIsLeft = sideA === 'left';
  const leftHand = aIsLeft ? a : b, rightHand = aIsLeft ? b : a;
  const fixedSwap = meanX(leftHand) > meanX(rightHand) ? swap : !swap;    // izquierda real = x mayor en imagen sin espejo
  const L = fixedSwap === swap ? leftHand : rightHand, R = fixedSwap === swap ? rightHand : leftHand;
  const neutral = { left: rollDeg(L.landmarks, aspect), right: rollDeg(R.landmarks, aspect) };
  if (Math.abs(neutral.left) > 35 || Math.abs(neutral.right) > 35) return { ok: false, motivo: 'Pon las manos derechas (dedos hacia arriba).' };
  return { ok: true, swap: fixedSwap, neutral, palm: { left: palmSize(L.landmarks, aspect), right: palmSize(R.landmarks, aspect) }, motivo: '' };
}

// ---------- combinación de ambas manos ----------
/**
 * Interpreta el fotograma completo.
 * @param hands [{ landmarks, handedness }]
 * @param state { calib: {swap, neutral}, prev: {left, right} }
 * @returns { tipo, comando, manos: {left?, right?} }
 *   tipo: 'comando' (comando = código del catálogo) | 'neutral' (sin movimiento) | 'stop' (ambos puños)
 *         | 'perdida' (sin manos) | 'ambiguo' | 'conflicto' (las dos manos piden algo distinto a la vez)
 */
export function interpret(hands, { aspect = 1, calib = { swap: true, neutral: { left: 0, right: 0 } }, prev = {}, t = DEFAULT_THRESHOLDS } = {}) {
  const manos = {};
  for (const h of hands ?? []) {
    const side = personSide(h.handedness, calib.swap);
    if (manos[side]) continue;                        // dos manos con la misma etiqueta: se toma la primera
    manos[side] = classifyHand(h.landmarks, side, { aspect, neutralRoll: calib.neutral?.[side] ?? 0, prev: prev[side] ?? null, t });
  }
  const L = manos.left, R = manos.right;
  if (!L && !R) return { tipo: 'perdida', comando: null, manos };
  if (L?.gesto === 'PUNO' && R?.gesto === 'PUNO') return { tipo: 'stop', comando: 'DETENER', manos };
  const cl = L ? LEFT_MAP[L.gesto] ?? null : null;
  const cr = R ? RIGHT_MAP[R.gesto] ?? null : null;
  if (cl && cr) return { tipo: 'conflicto', comando: null, manos };
  if (cl || cr) return { tipo: 'comando', comando: cl ?? cr, manos };
  if (L?.ambiguo || R?.ambiguo) return { tipo: 'ambiguo', comando: null, manos };
  return { tipo: 'neutral', comando: null, manos };
}
