/**
 * 5.2 Lectura de los sensores inerciales del teléfono (única parte que toca las APIs del navegador).
 *  - deviceorientation → alpha/beta/gamma en grados
 *  - devicemotion      → aceleración (m/s²) con y sin gravedad, velocidad angular (grados/s)
 * Requiere HTTPS. En iOS los permisos se piden desde un toque del usuario (requestPermission).
 * Cada muestra lleva una marca de tiempo MONOTÓNICA (performance.now) y el ángulo de la pantalla.
 * Las lecturas se procesan en el navegador; nunca se envían al servidor.
 */
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const xyz = (o) => (o ? { x: num(o.x), y: num(o.y), z: num(o.z) } : null);

export class SensorManager {
  #w; #onOrientation; #onMotion; #now; #running = false;
  #handlers = {};

  constructor({ target = globalThis, onOrientation = () => {}, onMotion = () => {}, now = () => performance.now() } = {}) {
    this.#w = target; this.#onOrientation = onOrientation; this.#onMotion = onMotion; this.#now = now;
    this.#handlers.orientation = (e) => this.#onOrientation({
      alpha: num(e.alpha), beta: num(e.beta), gamma: num(e.gamma), absolute: Boolean(e.absolute), angle: this.screenAngle(), t: this.#now(),
    });
    this.#handlers.motion = (e) => this.#onMotion({
      acceleration: xyz(e.acceleration), accelerationIncludingGravity: xyz(e.accelerationIncludingGravity),
      rotationRate: e.rotationRate ? { alpha: num(e.rotationRate.alpha), beta: num(e.rotationRate.beta), gamma: num(e.rotationRate.gamma) } : null,
      interval: num(e.interval), t: this.#now(),
    });
  }

  get running() { return this.#running; }

  /** Qué ofrece este navegador (sin pedir permisos). */
  support() {
    const w = this.#w;
    return { secure: Boolean(w.isSecureContext), orientation: 'DeviceOrientationEvent' in w, motion: 'DeviceMotionEvent' in w };
  }

  /** 0, 90, 180 o 270 según cómo esté girada la pantalla. */
  screenAngle() {
    const w = this.#w;
    const a = w.screen?.orientation?.angle ?? (typeof w.orientation === 'number' ? w.orientation : 0);
    return ((Math.round(a / 90) * 90) % 360 + 360) % 360;
  }

  /**
   * Pide permisos (si el navegador los exige) y registra los listeners. LLAMAR DESDE UN CLIC.
   * @returns { orientation: bool, motion: bool }  qué quedó activo
   */
  async start() {
    if (this.#running) return { orientation: true, motion: true };
    const s = this.support();
    if (!s.secure) throw new Error('Los sensores solo funcionan con HTTPS.');
    if (!s.orientation && !s.motion) throw new Error('Este navegador no ofrece sensores de orientación ni de movimiento.');
    const w = this.#w;
    const ask = (C) => (C && typeof C.requestPermission === 'function' ? C.requestPermission().catch(() => 'denied') : Promise.resolve('granted'));
    // iOS: ambas solicitudes en el mismo toque (sin await entre ellas) para no perder la activación del usuario.
    const [po, pm] = await Promise.all([ask(s.orientation ? w.DeviceOrientationEvent : null), ask(s.motion ? w.DeviceMotionEvent : null)]);
    const ok = { orientation: s.orientation && po === 'granted', motion: s.motion && pm === 'granted' };
    if (!ok.orientation && !ok.motion) throw new Error('Permiso de sensores denegado. Actívalo en los ajustes del navegador para este sitio.');
    if (ok.orientation) w.addEventListener('deviceorientation', this.#handlers.orientation);
    if (ok.motion) w.addEventListener('devicemotion', this.#handlers.motion);
    this.#running = true;
    return ok;
  }

  /** Retira los listeners (al desactivar no queda nada escuchando). */
  stop() {
    this.#w.removeEventListener('deviceorientation', this.#handlers.orientation);
    this.#w.removeEventListener('devicemotion', this.#handlers.motion);
    this.#running = false;
  }
}
