import { GestureArbiter } from '../cv/gestureArbiter.js';

/**
 * 5.2 Filtro temporal y arbitraje del control por SENSORES (puro: sin DOM ni red; el tiempo llega como `now`).
 * Reutiliza el árbitro de la 5.1 (estabilidad 250 ms, pérdida 200 ms, un solo movimiento activo) y le agrega:
 *  - Sacudida: suspende la inclinación mientras se reconoce; al terminar emite { type: 'shake', key } una sola vez.
 *  - Neutral obligatorio: tras armar, soltar la habilitación, una sacudida, un STOP o recalibrar,
 *    no se acepta ningún movimiento hasta volver a neutral de forma estable.
 * Acciones: { type: 'set', key } · { type: 'release' } · { type: 'stop', reason } · { type: 'shake', key, gesto }
 */
const REASON = { 'conflicto entre manos': 'conflicto de ejes', 'mano perdida': 'sensor sin datos', 'gesto ambiguo': 'lectura no válida' };

export class SensorArbiter {
  #arb; #stableMs; #needNeutral = true; #neutralSince = null;

  constructor({ timing = {} } = {}) {
    this.#arb = new GestureArbiter({ timing, pulseKeys: [] });
    this.#stableMs = timing.STABLE_MS ?? 250;
  }

  get active() { return this.#arb.active; }
  get needNeutral() { return this.#needNeutral; }

  /** Olvida lo activo y exige neutral. Devuelve true si había un movimiento activo (hay que soltarlo). */
  requireNeutral() {
    const had = this.#arb.reset();
    this.#needNeutral = true; this.#neutralSince = null;
    return had;
  }

  /**
   * @param x.valid       hay datos frescos de orientación
   * @param x.orient      resultado de interpretOrientation
   * @param x.shakePhase  fase del motor de sacudidas ('idle' | 'fase1' | 'lock' | 'settle')
   * @param x.shakeGesto  'ARRIBA' | 'ABAJO' | null (solo en la muestra en que se reconoce)
   * @param x.shakeKeys   { ARRIBA: key|null, ABAJO: key|null }
   */
  update({ valid, orient, shakePhase = 'idle', shakeGesto = null, shakeKeys = {} }, now) {
    const out = [];
    if (shakeGesto) {                                            // sacudida reconocida: una sola acción
      if (this.requireNeutral()) out.push({ type: 'release' });
      out.push({ type: 'shake', key: shakeKeys[shakeGesto] ?? null, gesto: shakeGesto });
      return out;
    }
    if (shakePhase === 'fase1' || shakePhase === 'lock') {      // reconociendo / bloqueo: la inclinación queda suspendida
      if (this.requireNeutral()) out.push({ type: 'release' });
      return out;
    }

    const frame = !valid ? { tipo: 'perdida' }
      : orient?.tipo === 'invalido' ? { tipo: 'ambiguo' }
      : orient?.tipo === 'conflicto' ? { tipo: 'conflicto' }
      : orient?.tipo === 'comando' ? { tipo: 'comando', comando: orient.comando }
      : { tipo: 'neutral' };

    if (this.#needNeutral) {                                     // nada se mueve hasta volver a neutral (estable)
      if (frame.tipo !== 'neutral') { this.#neutralSince = null; return out; }
      this.#neutralSince ??= now;
      if (now - this.#neutralSince >= this.#stableMs) { this.#needNeutral = false; this.#neutralSince = null; }
      return out;
    }

    for (const a of this.#arb.update(frame, now)) {
      if (a.type === 'stop') { this.requireNeutral(); out.push({ ...a, reason: REASON[a.reason] ?? a.reason }); }
      else out.push(a);
    }
    return out;
  }
}
