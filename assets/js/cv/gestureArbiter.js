/**
 * Filtro temporal y arbitraje de gestos (5.1) — sin DOM ni red; el tiempo llega como parámetro (`now` en ms).
 * Recibe la interpretación de cada fotograma (gestureEngine.interpret) y devuelve ACCIONES solo en las transiciones:
 *   { type: 'set', key }      mantener un movimiento (un solo movimiento activo)
 *   { type: 'pulse', key }    acción puntual (p. ej. SONIDO), una vez por gesto
 *   { type: 'release' }       soltar el movimiento activo (→ DETENER)
 *   { type: 'stop', reason }  DETENER inmediato (ambos puños, conflicto, pérdida o ambigüedad)
 * Nunca emite por fotograma: un gesto debe sostenerse STABLE_MS; pérdida/ambigüedad durante LOSS_MS detiene.
 */
export const DEFAULT_TIMING = Object.freeze({ STABLE_MS: 250, LOSS_MS: 200 });

const NONE = '·neutral';

export class GestureArbiter {
  #t; #pulse; #active = null; #cand = null; #candSince = 0; #badSince = null; #stopLatched = false; #pulseLatch = null;

  /** @param pulseKeys códigos que son acciones puntuales (no se mantienen) */
  constructor({ timing = DEFAULT_TIMING, pulseKeys = ['SONIDO'] } = {}) { this.#t = { ...DEFAULT_TIMING, ...timing }; this.#pulse = new Set(pulseKeys); }

  get active() { return this.#active; }

  /** Olvida todo (cámara cerrada, desarme). Devuelve true si había un movimiento activo (hay que soltarlo). */
  reset() {
    const had = this.#active !== null;
    this.#active = null; this.#cand = null; this.#badSince = null; this.#stopLatched = false; this.#pulseLatch = null;
    return had;
  }

  /** @param frame { tipo, comando }  @param now ms monotónico  @returns acciones[] */
  update(frame, now) {
    const out = [];
    const stopNow = (reason) => { this.#active = null; out.push({ type: 'stop', reason }); };

    if (frame.tipo === 'stop') {                                      // ambos puños: prioridad inmediata
      if (!this.#stopLatched) stopNow('ambos puños');
      this.#stopLatched = true; this.#cand = null; this.#badSince = null; this.#pulseLatch = null;
      return out;
    }
    this.#stopLatched = false;

    if (frame.tipo === 'conflicto') {                                 // las dos manos piden algo: se resuelve con STOP
      if (this.#active) stopNow('conflicto entre manos');
      this.#cand = null; this.#badSince = null;
      return out;
    }

    if (frame.tipo === 'perdida' || frame.tipo === 'ambiguo') {
      this.#cand = null;
      this.#badSince ??= now;
      if (this.#active && now - this.#badSince >= this.#t.LOSS_MS) stopNow(frame.tipo === 'perdida' ? 'mano perdida' : 'gesto ambiguo');
      return out;
    }
    this.#badSince = null;

    const key = frame.tipo === 'comando' && frame.comando ? frame.comando : NONE;
    if (key !== this.#cand) { this.#cand = key; this.#candSince = now; }
    if (now - this.#candSince < this.#t.STABLE_MS) return out;        // aún no es estable

    if (key === NONE) {
      this.#pulseLatch = null;
      if (this.#active) { this.#active = null; out.push({ type: 'release' }); }
      return out;
    }
    if (this.#pulse.has(key)) {
      if (this.#pulseLatch === key) return out;                       // ya se envió: hay que cambiar de gesto para repetir
      this.#pulseLatch = key;
      if (this.#active) { this.#active = null; out.push({ type: 'release' }); }
      out.push({ type: 'pulse', key });
      return out;
    }
    this.#pulseLatch = null;
    if (this.#active !== key) { this.#active = key; out.push({ type: 'set', key }); }
    return out;
  }
}
