# Control IoT — Control, Monitoreo y Administración

Aplicación web **solo de control** para un vehículo IoT: joystick circular táctil, botones del catálogo,
**DETENER**, ejecución de **DEMO** y panel de conectividad con **tres indicadores reales**.
HTML5 + CSS3 + Bootstrap 5.3 (local) + JavaScript ES6+ con módulos nativos. Sin build, sin dependencias en tiempo de ejecución.
Se publica **solo el frontend** en GitHub Pages; el backend (FastAPI + RDS) vive en AWS.

> Autor: **Carlos Omar Cruz Ramos**. El pie muestra «© 2026 Control IoT. Todos los derechos reservados. Desarrollado por Carlos Omar Cruz Ramos · 2026»; el nombre y el enlace se cambian en `js/config.js` (`STUDENT_NAME`, `STUDENT_URL`).

## Estructura

```
control-iot/
├── index.html                 Vista (HTML semántico + sprite de iconos inline)
├── assets/
│   ├── css/
│   │   ├── styles.css         Control de videojuego rojo/negro; una sola pantalla (sin scroll)
│   │   └── bootstrap.min.css  Bootstrap 5.3.8 (MIT, ver BOOTSTRAP-LICENSE)
│   ├── img/                   favicon.ico, favicon-32.png, apple-touch-icon.png, icon-192/512.png
│   └── js/
│       ├── app.js             Composición: crea los módulos y los conecta
│       ├── config.js          URL base, API_KEY, ID de vehículo, endpoints, tiempos
│       ├── services/          apiClient, vehicleService, monitorService, socketClient (WSS), healthMonitor
│       ├── domain/            catalog, commandController, demoController, monitorController
│       ├── state/             store, lastMovement (tarjeta), history (tabla)
│       ├── cv/                handTracker, gestureEngine (puro), gestureArbiter (sin DOM), handOverlay — señas 5.1
│       ├── sensors/           sensorManager, orientationEngine (puro), shakeEngine (puro), sensorArbiter (sin DOM) — sensores 5.2
│       ├── ui/                joystick, controlPanel, statusPanel, demoPanel, toast, monitorView, viewRouter, gestureControl, sensorControl
│       └── utils/             dom (anti-inyección), validators, errors, format, datetime, singleFlight, emitter
├── docs/                      ARQUITECTURA, CONTRATO_API, MONITOREO, VISION, SENSORES, PRUEBAS, SEGURIDAD, PUBLICACION, CHECKLIST
├── tests/                     cv-tests/cv-harness (señas) y sensors-tests/sensors-harness (sensores): unitarias e integración
└── .nojekyll
```

## Acceso
Al abrir la app (con `AUTH_ENABLED: true`) aparece la pantalla de acceso, con la misma forma del control:
- **Iniciar sesión** (izquierda): ADMINISTRADOR o USUARIO, con correo y contraseña.
- **Entrar como invitado** (botón redondo, derecha): sin cuenta. Toma sola la primera unidad de exhibición libre y abre una sesión temporal de 5 minutos (solo DETENER y demos de fábrica). Debajo se indica cuántas unidades hay libres; si no hay ninguna marcada como exhibición, lo dice.
- Para que el invitado funcione, en **Administración → Inventario** al menos una unidad debe estar marcada como **exhibición**.

## Vistas
- **CONTROL** (`#/control`): joystick, botones, DETENER y DEMO.
- **MIS VEHÍCULOS** (`#/vehiculos`, rol USUARIO) y **ADMINISTRACIÓN** (`#/administracion`, rol ADMINISTRADOR); ver v1.7.0 y v1.8.0.
- **MONITOREO** (`#/monitoreo`): último movimiento en tiempo real (REST + WSS) y tabla de los 10 últimos movimientos individuales persistidos, con fecha y hora en `America/Mexico_City`. Detalle, contratos y pruebas en [`docs/MONITOREO.md`](docs/MONITOREO.md).

## Ejecución local

```bash
cd control-iot
python3 -m http.server 8081          # o: npx serve .
# abre http://localhost:8081/
```

Parámetros opcionales de URL (útiles para pruebas):

| Parámetro | Ejemplo | Efecto |
|---|---|---|
| `vehiculo` | `?vehiculo=2` | Otro ID (entero positivo) |
| `api` | `?api=http://localhost:8000` | Otra API; solo se acepta `https://` o `http://localhost` |

Si pruebas contra tu API real desde `localhost:8081`, agrega ese origen a `CORS_ORIGINS` en el servidor (ver `docs/PUBLICACION.md`).

## Configuración (`assets/js/config.js`)

| Constante | Qué es |
|---|---|
| `APP_NAME`, `STUDENT_NAME`, `STUDENT_URL`, `YEAR` | Pie de página (el nombre enlaza a `STUDENT_URL`) |
| `API_KEY` | Clave `X-API-Key` incluida en el código (solo la usan ejecutar/cancelar DEMO) |
| `API_BASE_URL` | `https://drift-king.duckdns.org` (HTTPS) |
| `WS_BASE_URL` | Derivada: `https`→`wss` |
| `VEHICLE_ID` | `2` (grúa) |
| `ENDPOINTS` | Rutas reales del contrato (`docs/CONTRATO_API.md`) |
| `RENOVAR_MOVIMIENTO_MS` | `0` = no reenviar el comando mientras se mantiene presionado |

**La clave de API está en `API_KEY`** (`assets/js/config.js`): ya no se pide en pantalla. Como el sitio es público, cualquiera puede verla en el código; si cambias la clave en el servidor, actualízala aquí.

## Diseño

- **Control de videojuego** en rojo y negro (paleta `#010101 · #72130d · #a02216 · #cc2c20 · #dd3022 · #ec4e29`): joystick circular a la izquierda, **DETENER** grande al centro (con el selector de DEMO y sus iconos ▶ ✕) y botones circulares con icono a la derecha.
- **Una sola pantalla, sin deslizar**: el área del control se ajusta al espacio libre (`100dvh`, container queries). En **horizontal** (o pantallas anchas) se ve como mando; en **vertical** se apila: indicadores, joystick, botones, DETENER y DEMO.
- Los botones muestran icono + etiqueta cuando caben; en pantallas muy pequeñas solo icono (siempre con `aria-label`).
- «Acerca de» está en el icono ⓘ.
- Probado sin scroll ni solapes en 13 tamaños: 320×568 a 1920×1080, vertical y horizontal.

## Cómo funciona

1. Al abrir: `GET /vehiculos/{id}` → nombre, catálogo de comandos y DEMO. Solo aparecen los botones que **existen y están activos**.
2. **Joystick** (Pointer Events): arriba/abajo/izq./der. → `AVANZAR`/`RETROCEDER`/`GIRAR_IZQUIERDA`/`GIRAR_DERECHA`, con zona neutral e histéresis.
   Solo se envía una solicitud por **cambio de dirección**; al soltar → `DETENER`.
3. **Botones**: *mantenidos* (avanzar, brazo…) envían al presionar y `DETENER` al soltar; *puntuales* (giros 90°/360°, sonido) envían una vez.
4. **Un solo comando activo**: mientras un control está presionado los demás se deshabilitan; con una DEMO en curso solo funcionan **Cancelar** y **DETENER** (que cancela la DEMO).
5. **Evidencia por etapas** (nunca «ejecutado»): ✔ Solicitado → ✔ Aceptado por la API (201) → ✔ Evento WSS (mismo `timestamp`).
6. **DEMO**: `POST …/demos/{id}/iniciar` (202) y la secuencia, el orden y las pausas los ejecuta **el servidor**; la app muestra `demo_inicio`, cada `demo_movimiento`, `demo_fin`/`demo_cancelada`/`demo_error`. Los pasos de DEMO **no** entran al historial (lo garantiza el backend; verificado en las pruebas).

## Indicadores de conectividad

| Indicador | Fuente real | Estados |
|---|---|---|
| WebSocket (WSS) | Apertura/error/cierre del `WebSocket` del navegador | En línea · Conectando… / Reconectando… · Desconectado |
| Servidor AWS (APIs) | `GET /salud` cada 15 s (y al reconectar) | Disponible · Comprobando… · No disponible |
| Amazon RDS | `GET /salud/rds` (diagnóstico del backend) | Disponible · No disponible · **Sin verificar** |

RDS **nunca se supone**: si la API no responde o el backend no tiene `/salud/rds`, queda «Sin verificar».
Ninguno de los tres indica que el **vehículo físico** esté en línea (eso dependerá del ESP8266/ESP32 en una etapa posterior).

## Requisitos del backend (cambios incluidos en `backend-api-v1.1.zip`)

El backend original no tenía CORS ni `/salud`. La versión 1.1 agrega: controladores POO, `PUT`/`DELETE`,
CORS por `CORS_ORIGINS`, `GET /salud` y `GET /salud/rds`. Los `POST …/actualizar|eliminar|cancelar` anteriores siguen funcionando,
y **esta app usa POST para movimientos y acciones de DEMO**, por lo que es compatible con el backend anterior y el nuevo
(sin `/salud` la API se comprueba con una lectura real del vehículo, y RDS queda «Sin verificar»).

## Commits recomendados

```
chore: estructura inicial, .gitignore y .nojekyll
feat(ui): maqueta Mobile First con Bootstrap, favicon y pie con créditos
feat(api): cliente REST (GET/POST/PUT/DELETE), timeout y errores amigables
feat(ws): sesión WSS con reconexión, ping/pong y validación de eventos
feat(health): indicadores API AWS y RDS con diagnóstico real
feat(control): catálogo, controlador único de comandos y prioridad de DETENER
feat(joystick): Pointer Events con zona neutral e histéresis
feat(demo): selector, ejecutar y cancelar DEMO con seguimiento por WSS
docs: README, contrato, pruebas, seguridad y publicación
```

Más detalles: `docs/ARQUITECTURA.md`, `docs/CONTRATO_API.md`, `docs/PRUEBAS.md`, `docs/SEGURIDAD.md`, `docs/PUBLICACION.md`, `docs/CHECKLIST.md`.

## v1.4.0 — Cambios de interfaz
- Fondo totalmente negro; el rojo del control resalta.
- Encabezado y aviso de error con estilo *liquid glass* (variable `--glass-rgb` al final de `assets/css/styles.css`; `70, 140, 255` lo vuelve azul).
- Subir/bajar garra ahora es una **palanca** de un solo eje (`assets/js/ui/lever.js`): arrastra arriba = subir, abajo = bajar, al soltar vuelve al centro y envía DETENER.
- Los nombres de movimientos se muestran legibles («Girar a la derecha»), sin guiones bajos, en el cuadro de CONTROL y en MONITOREO.

## v1.5.0 — IA: voz y señas
- Quedan solo el botón **Sonido** y dos nuevos: **Voz** y **Señas** (los giros de 90°/360° ya no tienen botón; siguen existiendo en la API).
- **Voz**: el navegador convierte tu voz a texto (Web Speech API, `es-MX`; Chrome, Edge o Safari, con HTTPS) y lo envía a `POST /vehiculos/{id}/ia/instrucciones`. La IA del servidor lo traduce a movimientos y los ejecuta como una DEMO (se cancela con DETENER). Requiere `OPENAI_API_KEY` en el `.env` del servidor.
- **Señas** *(reemplazado en v1.9.0 por el control con dos manos)*: cámara + MediaPipe (en el navegador; el video no se envía). ☝️ avanzar · 👎 retroceder · ✌️ girar izquierda · 👍 girar derecha · ✋/✊ detener. Si la mano desaparece, el carro se detiene. Ajustes en `CONFIG.GESTURES` (`assets/js/config.js`). Necesita internet para cargar el modelo (jsDelivr y Google Storage).
- Pruebas: `e2e_ai.cjs` (micrófono y cámara simulados).

## v1.6.0 — Pantalla completa y nuevo diseño de controles
- **Pantalla completa:** botón ⛶ en el encabezado (Android/escritorio) que también fija la orientación horizontal. En el teléfono, además, la app es instalable: menú del navegador → «Instalar app» / «Añadir a pantalla de inicio» (`manifest.webmanifest`, `display: fullscreen`).
- Barra **MOVIMIENTO** centrada y en vidrio; joystick con el mismo diseño de la palanca; palanca más grande y sin iconos.
- **Sonido, Voz y Señas** solo con icono, en triángulo. **Sonido** es un interruptor: 1.er toque envía SONIDO y se ilumina; el 2.º envía DETENER y se apaga (DETENER general también lo apaga).
- **DETENER** octagonal y **DEMO** en tarjeta de vidrio; se quitó el botón ✕ (DETENER cancela la DEMO).

## v1.6.1 — DEMO más simple
- La DEMO es una píldora (selector + botón ▶). El ▶ se ilumina con la misma animación que Voz/Sonido/Señas mientras corre y se apaga al terminar.
- Los pasos de la DEMO aparecen en el letrero **MOVIMIENTO**; solo salen dos letreros de 4 s: «Demo iniciada» y «Demo finalizada» (o «cancelada» / error).
- Iconos de Sonido/Voz/Señas centrados. Los letreros (toasts) ahora son píldoras de vidrio.

## v1.6.2 — Créditos
- A la izquierda de «Desarrollado por» hay dos iconos que abren **GitHub** y **LinkedIn** del autor (`CONFIG.GITHUB_URL` y `CONFIG.LINKEDIN_URL` en `assets/js/config.js`; si dejas uno vacío, se oculta).


## v1.7.0 · ADMINISTRACIÓN (roles, Mis vehículos, invitados)
- **Navegación**: CONTROL | MONITOREO | MIS VEHÍCULOS (usuario) | ADMINISTRACIÓN (admin). Las vistas salen del rol que devuelve la API; ocultar un botón nunca sustituye la autorización del servidor.
- **Activación**: en `assets/js/config.js` cambia `AUTH_ENABLED` a `true` **solo cuando** la API corra con `AUTH_MODE=enforced` (ver `api/docs/ADMINISTRACION.md`). Con `false` la app funciona exactamente como 4.1/4.2.
- **Acceso**: inicio de sesión (ADMINISTRADOR/USUARIO) o prueba temporal de una unidad de exhibición (INVITADO). El access token vive solo en memoria; el refresh es una cookie HttpOnly. Ya no se usa la X-API-Key compartida.
- **Admin**: resumen con métricas reales, inventario (alta, baja, exhibición), modelos y límites físicos, clientes (alta, activar/desactivar, contraseña temporal), asignaciones y bitácora; todo paginado, con estados de carga/vacío/error y teclado.
- **Usuario**: sus unidades, autorizar/revocar soporte temporal, editor de demos propias (agregar, quitar, editar y reordenar pasos; el servidor valida límites).
- **Invitado**: catálogo público, cuenta regresiva, solo DETENER y demos de fábrica; sin joystick.
- Pruebas: `node e2e_admin.cjs` (con `run_fake_admin.py`). Dato: `?auth=1` activa el modo con roles solo en localhost.

## v1.8.0 · Acceso con invitado y diseño unificado
- **Entrar como invitado**: un solo botón, sin elegir de una lista; si la unidad se ocupó un instante antes (409), prueba la siguiente libre.
- **Pantalla de acceso** con la estética del control: cuerpo rojo con silueta de mando, campos en píldora, botón ENTRAR como DETENER y píldoras de vidrio para el estado.
- **ADMINISTRACIÓN y MIS VEHÍCULOS** con el mismo cuerpo rojo/negro que CONTROL y MONITOREO (pestañas tipo píldora, tarjetas, formularios y tablas oscuras).
- «Comprobando sesión…» mientras se recupera la sesión; las peticiones de sesión se cortan a los 8 s (antes la app se quedaba en «Cargando…» si la API no respondía).
- Invitado: DETENER y DEMO centrados en el control.
- Celular en vertical: el nombre del vehículo va en su propia fila del encabezado (antes se recortaba).

## v1.9.0 · 5.1 Visión por computadora: señas con ambas manos
- **MediaPipe Hand Landmarker** (modo VIDEO, 2 manos, 21 puntos por mano) en lugar del reconocedor de una mano. Versión fija 0.10.14 + modelo oficial.
- Panel **Señas · 2 manos**: video con Canvas superpuesto (puntos y conexiones, etiqueta Izquierda/Derecha y gesto), estado de cámara, comando, aceptación HTTP, último evento WSS, registro con hora, leyenda de gestos, **Calibrar**, **Armar envío** y **DETENER**.
- **Mano izquierda = desplazamiento** (abierta avanza, inclinada gira, «V» retrocede); **mano derecha = mecanismos** (índice arriba/abajo = garra, «OK» = sonido). **Ambos puños = DETENER inmediato.**
- Estados **DESARMADO → LOCAL (simulación) → ARMADO ⇄ ENVIANDO**, y **ERROR** con rearme manual. Arranca desarmado; solo se arma con calibración, API y WSS disponibles.
- Gesto estable 250 ms; pérdida o ambigüedad 200 ms → DETENER; conflicto entre manos → DETENER; nunca un envío por fotograma.
- Pruebas: `tests/cv-tests.html` (39 unitarias) y `tests/cv-harness.html` (22 de integración). Detalle, geometría, tabla de gestos y verificación con Postman en [`docs/VISION.md`](docs/VISION.md).

## v1.10.0 · 5.2 Electrónica sensorial: control con el giroscopio y el acelerómetro del teléfono
- Botón **Sensores** (icono de teléfono) junto a Voz y Señas. Abre el panel **Sensores · teléfono**: teléfono dibujado que se inclina con el real, nivel con zona muerta, brújula relativa, lecturas en vivo de **alpha/beta/gamma (°)** y **aceleración X/Y/Z (m/s²)**, aceleración vertical, gesto, comando, aceptación HTTP, último evento WSS, enlaces WSS/API/RDS y registro con hora.
- **Inclinar adelante/atrás = avanzar/retroceder**, **inclinar a los lados = girar orugas**, **sacudida vertical arriba/abajo = subir/bajar garra** (pulso de 500 ms y luego DETENER). La rotación horizontal (cabina) se muestra, pero la Grúa **no tiene comando de cabina** en su catálogo, así que no envía nada (no se inventan códigos).
- Seguridad: arranca **desarmado**; **modo local** para probar; al armar, solo se mueve mientras mantienes **«Mantener para mover»** (hombre muerto). Soltarlo, perder datos del sensor, un conflicto entre ejes, girar la pantalla, ocultar la página, caer el WSS o la API → DETENER y rearme o neutral obligatorio.
- Una sola fuente de control a la vez: abrir Sensores cierra Señas y al revés.
- Las lecturas se procesan en el teléfono; solo se envían comandos. Requiere HTTPS (GitHub Pages). En iOS los permisos se piden con el botón **Activar sensores**.
- En computadora hay un **simulador de escritorio** (deslizadores y «Sacudir ↑/↓») que **solo** funciona en modo local.
- Pruebas: `tests/sensors-tests.html` (34 unitarias) y `tests/sensors-harness.html` (27 de integración). Detalle, fórmulas, umbrales y verificación con Postman en [`docs/SENSORES.md`](docs/SENSORES.md).
