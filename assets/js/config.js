/**
 * Configuración de la aplicación. OJO: este archivo se publica tal cual en GitHub Pages,
 * así que API_KEY queda visible para cualquiera que abra el código de la página.
 * No pongas aquí claves de AWS ni datos de RDS.
 */
const params = new URLSearchParams(globalThis.location?.search ?? '');

/** Permite probar otro servidor con ?api=https://... solo si es HTTPS (o localhost). */
function resolveApiBase(defaultUrl) {
  const candidate = params.get('api');
  if (!candidate) return defaultUrl;
  try {
    const u = new URL(candidate);
    const local = ['localhost', '127.0.0.1'].includes(u.hostname);
    if (u.protocol === 'https:' || (u.protocol === 'http:' && local)) return u.origin;
  } catch { /* se ignora y se usa el valor por defecto */ }
  return defaultUrl;
}

function resolveVehicleId(defaultId) {
  const n = Number(params.get('vehiculo'));
  return Number.isInteger(n) && n > 0 ? n : defaultId;
}

const API_BASE_URL = resolveApiBase('https://drift-king.duckdns.org');

export const CONFIG = Object.freeze({
  /** Datos del pie de página: © AÑO APP_NAME. Todos los derechos reservados. Desarrollado por STUDENT_NAME · AÑO */
  APP_NAME: 'Control IoT',
  STUDENT_NAME: 'Carlos Omar Cruz Ramos',
  GITHUB_URL: 'https://github.com/agucateC',        // '' para ocultar el enlace
  LINKEDIN_URL: 'https://www.linkedin.com/in/carlos-omar-cruz-ramos',   // '' para ocultar el enlace
  YEAR: 2026,

  API_BASE_URL,
  /** ADMINISTRACIÓN: false = comportamiento 4.1/4.2 (X-API-Key). true = login con roles (requiere AUTH_MODE=enforced en la API). */
  AUTH_ENABLED: true,   // ?auth=1 solo para pruebas locales
  GUEST_MINUTES_HINT: 5,
  /** Clave X-API-Key para las operaciones protegidas (ejecutar/cancelar DEMO). */
  API_KEY: '7TME%??xjdu%Nohiul%*P%7Ni!37oR@',
  /** WSS derivado de la misma base: https→wss (nunca ws:// desde una página HTTPS). */
  WS_BASE_URL: API_BASE_URL.replace(/^http/i, 'ws'),
  VEHICLE_ID: resolveVehicleId(2),

  /** Endpoints REALES del contrato de la API (ver docs/CONTRATO_API.md). */
  ENDPOINTS: Object.freeze({
    detalle: (id) => `/vehiculos/${id}`,
    movimientos: (id) => `/vehiculos/${id}/movimientos`,
    iniciarDemo: (id, demo) => `/vehiculos/${id}/demos/${demo}/iniciar`,
    cancelarDemo: (id) => `/vehiculos/${id}/ejecucion-demo/cancelar`,
    ejecucionDemo: (id) => `/vehiculos/${id}/ejecucion-demo`,
    estado: (id) => `/vehiculos/${id}/estado`,
    historial: (id) => `/vehiculos/${id}/historial`,
    salud: '/salud',
    saludRds: '/salud/rds',
    ws: (id) => `/ws/vehiculos/${id}`,
    instrucciones: (id) => `/vehiculos/${id}/ia/instrucciones`,
    // --- ADMINISTRACIÓN (rutas nuevas de la API v1.3.0) ---
    login: '/auth/login', refresh: '/auth/refresh', logout: '/auth/logout', me: '/auth/me', password: '/auth/password',
    misVehiculos: '/mis-vehiculos', soporte: (u) => `/mis-vehiculos/${u}/soporte`,
    catalogo: '/invitado/catalogo', sesionesInvitado: '/invitado/sesiones', sesionInvitado: '/invitado/sesion',
    vehiculos: '/vehiculos', comandos: (id) => `/vehiculos/${id}/comandos`,
    demos: (id) => `/vehiculos/${id}/demos`, demo: (id, d) => `/vehiculos/${id}/demos/${d}`,
    demoMovs: (id, d) => `/vehiculos/${id}/demos/${d}/movimientos`, demoMov: (id, d, m) => `/vehiculos/${id}/demos/${d}/movimientos/${m}`,
    admin: Object.freeze({
      metricas: '/admin/metricas', modelos: '/admin/modelos', modelo: (i) => `/admin/modelos/${i}`,
      unidades: '/admin/unidades', unidad: (i) => `/admin/unidades/${i}`,
      clientes: '/admin/clientes', cliente: (i) => `/admin/clientes/${i}`, resetPassword: (i) => `/admin/clientes/${i}/restablecer-password`,
      asignaciones: '/admin/asignaciones', asignacion: (u) => `/admin/asignaciones/${u}`, auditoria: '/admin/auditoria',
    }),
  }),

  /** MONITOREO. El backend devuelve ya los 10 más recientes (GET /historial) y MySQL entrega fechas sin zona. */
  HISTORY_LIMIT: 10,
  DISPLAY_TIME_ZONE: 'America/Mexico_City',
  SERVER_NAIVE_IS_UTC: true,                 // fecha_hora / fecha_actualizacion sin zona = UTC (ver docs/MONITOREO.md)
  HISTORY_RETRY_MS: [500, 1500],             // reintentos acotados si el evento WSS aún no aparece en el historial
  CLOCK_SKEW_WARN_MS: 5 * 60 * 1000,         // aviso si la hora de BD y la del evento difieren más que esto

  /** IA: voz (Web Speech API del navegador → POST /ia/instrucciones). */
  VOICE_LANG: 'es-MX',
  VOICE_REQUEST_TIMEOUT_MS: 25000,           // la IA tarda más que un movimiento normal

  /**
   * 5.1 Visión por computadora: MediaPipe Hand Landmarker (2 manos, 21 puntos c/u) en el navegador; el video no se envía.
   * Versiones FIJAS: el módulo y el WASM deben ser de la misma versión; el modelo es el oficial de Google.
   */
  GESTURES: Object.freeze({
    MEDIAPIPE_MODULE: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs',
    MEDIAPIPE_WASM: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm',
    MODEL_URL: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
    MIN_DETECTION: 0.6, MIN_PRESENCE: 0.6, MIN_TRACKING: 0.5,
    MIN_FRAME_MS: 40,          // ≤ 25 inferencias por segundo (no bloquea la interfaz)
    STABLE_MS: 250,            // un gesto debe sostenerse así para enviarse
    LOSS_MS: 200,              // mano perdida o gesto ambiguo así de seguido → DETENER
    CALIB_MS: 800,             // ambas manos abiertas y quietas este tiempo para calibrar
    /** Umbrales geométricos (ver assets/js/cv/gestureEngine.js y docs/VISION.md). */
    THRESHOLDS: Object.freeze({ EXTENDED_DEG: 155, CURLED_DEG: 115, TILT_ON_DEG: 25, TILT_OFF_DEG: 15, PINCH_ON: 0.28, POINT_UP_DEG: 50 }),
  }),

  /**
   * 5.2 Electrónica sensorial: giroscopio + acelerómetro del teléfono (DeviceOrientationEvent / DeviceMotionEvent).
   * Las lecturas se procesan en el navegador; solo se envían comandos. Umbrales ajustables (ver docs/SENSORES.md).
   */
  SENSORS: Object.freeze({
    TICK_MS: 50,               // interpretación y arbitraje 20 veces por segundo (nunca un POST por muestra)
    STALE_MS: 500,             // una lectura más vieja que esto es inválida → no se envía nada
    STABLE_MS: 250,            // una postura debe sostenerse así para enviarse
    LOSS_MS: 200,              // sin datos válidos así de seguido con un movimiento activo → DETENER
    CALIB_MS: 800,             // quieto este tiempo para capturar la neutral
    CALIB_MAX_SPREAD_DEG: 3, CALIB_MAX_YAW_SPREAD_DEG: 5,
    ORIENTATION: Object.freeze({
      DEAD_TRACK_DEG: 10, DEAD_CABIN_DEG: 15, HYST_DEG: 4, DOMINANCE: 1.6, MAX_TILT_DEG: 70, FILTER_K: 0.25,
      SIGNS: Object.freeze({ pitch: -1, roll: 1, yaw: 1 }),   // verificados con el teléfono: −beta = hacia delante
    }),
    SHAKE: Object.freeze({ THRESHOLD: 5, BRAKE_RATIO: 0.6, WIN_MIN_MS: 100, WIN_MAX_MS: 300, LOCK_MS: 800, PULSE_MS: 500 }),
    /** Claves del catálogo (catalog.js). Si el vehículo no tiene alguna, ese gesto no envía nada. */
    KEYS: Object.freeze({
      forward: 'AVANZAR', back: 'RETROCEDER', left: 'GIRAR_IZQUIERDA', right: 'GIRAR_DERECHA',
      cabinLeft: 'CABINA_IZQUIERDA', cabinRight: 'CABINA_DERECHA', up: 'SUBIR_BRAZO', down: 'BAJAR_BRAZO',
    }),
  }),

  PAGE_SIZE: 10,
  REQUEST_TIMEOUT_MS: 8000,
  MOVE_TIMEOUT_MS: 5000,
  HEALTH_INTERVAL_MS: 15000,
  HEALTH_TIMEOUT_MS: 5000,
  WS_PING_MS: 20000,
  WS_PONG_TIMEOUT_MS: 8000,
  WS_BACKOFF_MS: [1000, 2000, 4000, 8000, 15000],
  /** Espera máxima del evento WS que corresponde a un POST aceptado. */
  EVENT_WAIT_MS: 3000,
  /**
   * 0 = no reenviar el comando mientras se mantiene presionado (evita POST repetitivos e historial duplicado).
   * Si tu firmware corta el movimiento a los N ms, pon un valor menor (p. ej. 3500) para renovarlo.
   */
  RENOVAR_MOVIMIENTO_MS: 0,
});
