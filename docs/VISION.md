# 5.1 Visión por computadora para IoT — señas con ambas manos

Reconocimiento de gestos con **MediaPipe Hand Landmarker** (21 puntos por mano, 2 manos) dentro de la aplicación CONTROL.
La cámara y el modelo corren **en el navegador**: el video no se graba ni se envía a ningún servidor.
Los gestos se traducen a códigos reales del catálogo del vehículo y se envían por la misma tubería REST del joystick;
la evidencia llega por el WebSocket (WSS) de la API en AWS.

> Nota: la práctica original pide un proyecto separado en Vercel. Por decisión del autor se integró directamente en CONTROL
> (la «integración posterior» de la sección 9 ya queda hecha). Los módulos de `assets/js/cv/` no dependen del DOM de CONTROL
> y pueden copiarse a un proyecto independiente sin cambios.

## Arquitectura

```
Cámara ─► handTracker.js ─► gestureEngine.js ─► gestureArbiter.js ─► gestureControl.js ─► CommandController ─► POST /vehiculos/{id}/movimientos
 (getUserMedia)  (MediaPipe,       (geometría pura:      (filtro 250 ms,        (estados, panel,       (un solo movimiento,        │
                  2 manos, rAF)     gesto por mano)       pérdida 200 ms,        calibración, log)      DETENER prioritario)         ▼
                                                          conflicto → STOP)                                                    evento WSS movimiento_individual
handOverlay.js: dibuja los 21 puntos y conexiones de cada mano en un Canvas sobre el video (espejo).
```

| Módulo | Responsabilidad | Depende de |
|---|---|---|
| `assets/js/cv/handTracker.js` | Cámara (`getUserMedia({video, audio:false})`), carga de MediaPipe, ciclo `requestAnimationFrame` + `detectForVideo(video, performance.now())` solo con fotogramas nuevos, ≤ 25 inferencias/s, liberación de tracks | MediaPipe (CDN) |
| `assets/js/cv/gestureEngine.js` | **Funciones puras**: ángulos de dedos, inclinación 0→9, distancia 4–8 / palma, lateralidad, calibración, gesto por mano e interpretación de ambas manos | nada |
| `assets/js/cv/gestureArbiter.js` | **Sin DOM**: filtro temporal (estable 250 ms), pérdida/ambigüedad 200 ms → STOP, ambos puños → STOP inmediato, conflicto → STOP, acciones solo en transiciones | nada |
| `assets/js/cv/handOverlay.js` | Dibujo en Canvas (espejo, etiquetas legibles) | Canvas 2D |
| `assets/js/ui/gestureControl.js` | Estados DESARMADO/LOCAL/ARMADO/ENVIANDO/ERROR, calibración, panel, registro con hora, evidencia HTTP/WSS | los anteriores + `CommandController` |

Versiones fijas (`assets/js/config.js` → `GESTURES`): `@mediapipe/tasks-vision@0.10.14` (módulo y WASM de la misma versión) y el modelo oficial
`hand_landmarker/float16/1/hand_landmarker.task`. Modo `VIDEO`, `numHands: 2`, delegado GPU con respaldo a CPU.

## Geometría (21 puntos)

`0` muñeca · `1–4` pulgar · `5–8` índice · `9–12` medio · `13–16` anular · `17–20` meñique. x, y normalizados (0–1); z relativo a la muñeca.

- **Tamaño de palma**: distancia 0→9. Todas las distancias se normalizan con ella (no importa qué tan lejos esté la mano).
- **Dedo extendido/doblado**: ángulo 3D en la articulación PIP (MCP–PIP–punta). ≥ 155° extendido, ≤ 115° doblado, en medio = *dudoso*.
- **Inclinación**: ángulo del vector 0→9 respecto a la vertical, corrigiendo relación de aspecto y espejo; se resta la posición neutral calibrada.
- **«OK»**: distancia 4–8 / palma ≤ 0.28 con medio, anular y meñique extendidos.
- **Índice arriba/abajo**: ángulo del vector 5→8 respecto a la vertical (≤ 50° arriba, ≥ 130° abajo).
- **Lateralidad**: MediaPipe etiqueta suponiendo imagen en espejo; la cámara frontal no lo está, así que se invierte. La calibración lo **verifica** con la posición de las manos (la izquierda real aparece a la derecha de la imagen sin espejo) y lo corrige si hace falta.

## Tabla de gestos → comandos reales

| Mano | Gesto | Regla | Comando del catálogo |
|---|---|---|---|
| Izquierda | Abierta y derecha | 4 dedos extendidos, \|inclinación\| < 25° | `AVANZAR` |
| Izquierda | Abierta inclinada a su izquierda / derecha | inclinación ≤ −25° / ≥ 25° (se suelta por debajo de 15°: histéresis) | `GIRAR_IZQUIERDA` / `GIRAR_DERECHA` |
| Izquierda | «V» | índice y medio extendidos, anular y meñique doblados | `RETROCEDER` |
| Izquierda | Puño | 4 dedos doblados | sin movimiento (soltar → `DETENER`) |
| Derecha | Índice arriba / abajo | solo índice extendido, dirección 5→8 | `SUBIR_BRAZO` / `BAJAR_BRAZO` |
| Derecha | «OK» | pulgar toca índice | `SONIDO` (puntual, una vez por gesto) |
| Derecha | Abierta o puño | — | sin comando |
| Ambas | Puños | — | `DETENER` **inmediato** |
| — | Sin manos o gesto dudoso ≥ 200 ms | — | `DETENER` (si había movimiento) |
| — | Las dos manos piden algo a la vez | conflicto | `DETENER` |

Todos los umbrales están en `CONFIG.GESTURES.THRESHOLDS`, `STABLE_MS`, `LOSS_MS` y `CALIB_MS`.

## Estados y seguridad

| Estado | Qué pasa |
|---|---|
| **DESARMADO** | Cámara abierta, se dibujan las manos; no hay calibración y nada se envía. |
| **LOCAL** | Calibrado. Los gestos se interpretan y se registran como «Simulado: …» sin enviar nada. |
| **ARMADO** | Solo si hay calibración, catálogo cargado, API disponible y WSS conectado. Los gestos estables se envían. |
| **ENVIANDO** | Hay una solicitud en vuelo (la serializa el `CommandController`). |
| **ERROR** | Fallo HTTP, WSS caído o API no disponible: se solicita DETENER si REST sigue accesible, se descarta lo pendiente y se exige **rearme manual**. |

- Un solo movimiento activo; cambiar de dirección = soltar (DETENER) y pedir el nuevo. Nunca se envía por fotograma.
- DETENER del panel, el DETENER grande o `Esc` tienen prioridad y **desarman** el envío (no se reanuda solo).
- Cerrar la cámara, ocultar la página, salir de CONTROL o iniciar una DEMO apagan la cámara y sueltan el movimiento.
- Al rearmar no se reproduce ningún comando pendiente: el gesto debe volver a ser estable 250 ms.
- La aceptación HTTP y el evento WSS prueban el **mensaje**, no la ejecución física. Una conexión física requerirá un watchdog en el dispositivo.
- Sin claves en el código: se usa la sesión con roles de la app (token en memoria). Mensajes con `textContent`, nunca `innerHTML`.

## Cómo verificar REST y WSS (sin hardware)

1. Abre la app, inicia sesión (USUARIO o ADMINISTRADOR) y entra a CONTROL.
2. En Postman: **New → WebSocket**, URL `wss://drift-king.duckdns.org/ws/vehiculos/{id}`, **Connect** (con la autenticación que pida tu API).
3. En la app: **Señas** → **Calibrar** (ambas manos abiertas) → prueba en LOCAL → **Armar envío**.
4. Haz cada gesto 1 s. En el panel verás *Comando*, *HTTP: Aceptado por la API* y *WSS: Evento recibido*; en Postman, el evento `movimiento_individual` con el mismo código y hora.
5. Repite con ambos puños, perdiendo la mano y apagando la red (DevTools → Offline) para ver el desarme.

## Pruebas automatizadas

Con un servidor local (`python -m http.server 8081`):

| Página | Qué prueba | Resultado |
|---|---|---|
| `tests/cv-tests.html` | 39 pruebas unitarias con landmarks sintéticos: estados de dedos, inclinación (incl. relación 4:3), lateralidad, cada gesto, zona muerta e histéresis, mano invertida, calibración (incl. corrección de lateralidad), filtro 250 ms, pérdida 200 ms, ambos puños, conflicto, sonido puntual, sin ráfagas | 39/39 ✔ |
| `tests/cv-harness.html` | 22 comprobaciones del panel completo con cámara y comandos simulados: desarmado, calibración, modo local, no armar sin WSS, envío único, cambio de dirección, pérdida, ambos puños, conflicto, sonido, caída de WSS → ERROR, sin reenvío tras rearmar, DETENER externo y del panel, cerrar cámara, página oculta | 22/22 ✔ |

Además se verificó que el modelo fijado carga en Chrome (GPU) y responde `landmarks` + `handedness` con `numHands: 2`.
**No se probaron con una cámara real** la precisión, la latencia ni los falsos positivos; eso queda para la prueba manual con evidencias (capturas).

## Limitaciones conocidas

- La inclinación es en el plano de la imagen (roll); no se usa la profundidad (z) para avanzar/retroceder porque es ruidosa con una sola cámara.
- Con poca luz o manos muy cerca del borde, MediaPipe pierde el seguimiento: por diseño eso detiene el vehículo.
- La primera carga del modelo descarga ~8 MB del CDN (puede tardar en redes lentas).
