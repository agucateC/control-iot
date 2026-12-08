/**
 * Cámara + MediaPipe Hand Landmarker (modo VIDEO, 2 manos). Todo corre en el navegador: el video no sale del equipo.
 * Solo procesa fotogramas NUEVOS (currentTime distinto) con requestAnimationFrame y detectForVideo(video, performance.now()).
 * Llama onFrame({ hands: [{ landmarks, handedness, score }], aspect, width, height }) por cada fotograma procesado.
 */
const CAM_ERRORS = Object.freeze({
  NotAllowedError: 'Permiso de cámara denegado. Actívalo en el navegador.',
  NotFoundError: 'No se encontró una cámara.',
  NotReadableError: 'La cámara está en uso por otra aplicación.',
  OverconstrainedError: 'La cámara no admite la resolución pedida.',
  SecurityError: 'La cámara solo funciona en HTTPS o localhost.',
});

export class HandTracker {
  #cfg; #video; #onFrame; #landmarker = null; #loading = null; #stream = null; #raf = 0; #lastTime = -1; #lastRun = 0; #running = false;

  constructor({ video, config, onFrame }) { this.#video = video; this.#cfg = config; this.#onFrame = onFrame; }

  get running() { return this.#running; }

  static cameraError(e) {
    return CAM_ERRORS[e?.name] ?? (e?.name ? 'No se pudo iniciar la cámara.' : 'No se pudo cargar el modelo de manos (¿sin internet?).');
  }

  /** Abre la cámara y carga el modelo (una sola vez). Lanza Error con mensaje entendible. */
  async start() {
    if (this.#running) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Este navegador no permite usar la cámara (se requiere HTTPS).');
    this.#running = true;
    try {
      const modelP = this.#landmarker ? Promise.resolve(this.#landmarker) : (this.#loading ??= this.#load());
      this.#stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      if (!this.#running) { this.#release(); return; }
      this.#video.srcObject = this.#stream;
      await new Promise((r) => (this.#video.readyState >= 1 ? r() : this.#video.addEventListener('loadedmetadata', r, { once: true })));
      await this.#video.play().catch(() => {});
      this.#landmarker = await modelP;
      if (!this.#running) return;
      this.#lastTime = -1;
      this.#loop();
    } catch (e) {
      this.#loading = null;
      this.stop();
      throw new Error(HandTracker.cameraError(e));
    }
  }

  async #load() {
    const c = this.#cfg;
    const { FilesetResolver, HandLandmarker } = await import(/* @vite-ignore */ c.MEDIAPIPE_MODULE);
    const fileset = await FilesetResolver.forVisionTasks(c.MEDIAPIPE_WASM);
    const make = (delegate) => HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: c.MODEL_URL, delegate }, runningMode: 'VIDEO', numHands: 2,
      minHandDetectionConfidence: c.MIN_DETECTION, minHandPresenceConfidence: c.MIN_PRESENCE, minTrackingConfidence: c.MIN_TRACKING,
    });
    try { return await make('GPU'); } catch { return make('CPU'); }
  }

  #loop = () => {
    if (!this.#running) return;
    this.#raf = requestAnimationFrame(this.#loop);
    const v = this.#video, now = performance.now();
    if (v.readyState < 2 || v.currentTime === this.#lastTime || now - this.#lastRun < this.#cfg.MIN_FRAME_MS) return;   // solo fotogramas nuevos, FPS limitado
    this.#lastTime = v.currentTime; this.#lastRun = now;
    let res;
    try { res = this.#landmarker.detectForVideo(v, now); } catch { return; }               // un fotograma fallido se ignora
    const hands = (res?.landmarks ?? []).map((landmarks, i) => {
      const h = res.handedness?.[i]?.[0] ?? res.handednesses?.[i]?.[0];
      return { landmarks, handedness: h?.categoryName ?? 'Right', score: h?.score ?? 0 };
    });
    const width = v.videoWidth || 640, height = v.videoHeight || 480;
    this.#onFrame({ hands, aspect: width / height, width, height, t: now });
  };

  #release() {
    this.#stream?.getTracks().forEach((t) => t.stop());
    this.#stream = null;
    this.#video.srcObject = null;
  }

  /** Cierra la cámara y cancela el ciclo (el modelo se conserva para la próxima vez). */
  stop() {
    this.#running = false;
    cancelAnimationFrame(this.#raf);
    this.#release();
  }
}
