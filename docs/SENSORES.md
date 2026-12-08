# 5.2 Electrónica sensorial para IoT — control con los sensores del teléfono

El giroscopio y el acelerómetro del teléfono controlan la Grúa (vehículo 2) **dentro de CONTROL**.
Las lecturas se procesan en el navegador del teléfono; al servidor solo llegan **comandos del catálogo**, por la misma
tubería REST del joystick y de las señas. La evidencia llega por el WebSocket (WSS) de la API en AWS.

> Nota: la práctica pide una aplicación independiente (`practica-5-2-sensores-iot`). Por decisión del autor se integró
> directamente en CONTROL, igual que la 5.1. Los módulos de `assets/js/sensors/` no dependen del DOM de CONTROL ni de la red
> y pueden copiarse a un proyecto separado sin cambios (sección 9 de la práctica).

## Arquitectura

```
Teléfono ─► sensorManager.js ─► orientationEngine.js ─┐
 (deviceorientation /  (permisos, listeners,  (puro: ejes de pantalla,  ├─► sensorArbiter.js ─► sensorControl.js ─► CommandController ─► POST /vehiculos/{id}/movimientos
  devicemotion, HTTPS)  tiempo monotónico)     calibración, zona muerta, │    (sin DOM: estable       (estados, panel,      (un solo movimiento,           │
                                               histéresis, conflicto)   │     250 ms, pérdida 200 ms, hombre muerto,      DETENER prioritario)            ▼
                                          ─► shakeEngine.js ────────────┘     sacudida, neutral)      pulso 500 ms)                                  evento WSS movimiento_individual
                                               (puro: vertical del mundo,
                                                impulso + frenado, bloqueo)
```

| Módulo | Responsabilidad | Depende de |
|---|---|---|
| `assets/js/sensors/sensorManager.js` | Disponibilidad, HTTPS, `requestPermission` (iOS) desde un toque, listeners `deviceorientation`/`devicemotion`, normaliza `null`/`NaN`, marca `performance.now()` y ángulo de pantalla; `stop()` retira los listeners | APIs del navegador |
| `assets/js/sensors/orientationEngine.js` | **Puro**: ejes según la orientación de pantalla, filtro exponencial, calibración (media circular de alpha), diferencias relativas (alpha normalizado a −180…180), zona muerta, histéresis, dominancia y conflicto | nada |
| `assets/js/sensors/shakeEngine.js` | **Puro**: vector «arriba» del mundo, proyección de la aceleración lineal, estimación de gravedad si `acceleration` es null, máquina de estados impulso → frenado → bloqueo | nada |
| `assets/js/sensors/sensorArbiter.js` | **Sin DOM**: reutiliza `GestureArbiter` de la 5.1 (estable 250 ms, pérdida 200 ms, un solo movimiento) y agrega suspensión durante la sacudida y **neutral obligatorio** | `cv/gestureArbiter.js` |
| `assets/js/ui/sensorControl.js` | Estados DESARMADO/LOCAL/ARMADO/ENVIANDO/ERROR, calibración, hombre muerto, pulso de 500 ms, panel, simulador de escritorio, evidencia HTTP/WSS, registro con hora | los anteriores + `CommandController` |

Principios: **SRP** (un módulo por responsabilidad), **OCP** (umbrales y claves en `CONFIG.SENSORS`; otro vehículo con comando de cabina
se habilita solo agregando el alias en `catalog.js`), **DIP** (`SensorControl` recibe el `CommandController` y una fábrica de sensores
inyectable: las pruebas usan un teléfono simulado).

## Contratos reales usados (sin cambios en el backend)

| Qué | Método y ruta | Notas |
|---|---|---|
| Catálogo | `GET /vehiculos/2` (Bearer) | `comandos[]`: id, código, nombre, activo |
| Enviar comando | `POST /vehiculos/2/movimientos` `{ "id_comando": …, "origen": "CONTROL_WEB" }` (Bearer) | 201 con `codigo` y `timestamp`; nunca por GET |
| Evento | `wss://drift-king.duckdns.org/ws/vehiculos/2` | `movimiento_individual` con el mismo `timestamp` del POST |
| Salud | `GET /salud`, `GET /salud/rds` | indicadores AWS y RDS («Sin verificar» si no hay diagnóstico) |

## Gestos → catálogo real de la Grúa

| Gesto | Eje | Zona muerta | Comando | Código |
|---|---|---|---|---|
| Inclinar hacia delante | −beta (pitch) | 10° | AVANZAR | 1 |
| Inclinar hacia atrás | +beta | 10° | RETROCEDER | 2 |
| Inclinar a la izquierda (orugas) | −gamma (roll) | 10° | GIRO_IZQUIERDA | 3 |
| Inclinar a la derecha (orugas) | +gamma | 10° | GIRO_DERECHA | 4 |
| Girar en horizontal (cabina) | alpha relativo | 15° | **sin comando de cabina en el catálogo** → no envía | — |
| Sacudida hacia arriba | vertical del mundo | 5 m/s² | LEVANTAR_GRUA durante 500 ms, luego DETENER | 5 → 7 |
| Sacudida hacia abajo | vertical del mundo | 5 m/s² | BAJAR_GRUA durante 500 ms, luego DETENER | 6 → 7 |
| Botón táctil «Sonido» | — | — | SONIDO | 10 |
| Neutral · soltar «Mantener» · conflicto · sin datos | — | — | DETENER | 7 |

Los códigos no se escriben en el código: `sensorControl` pide al catálogo cargado de la API cada clave de `CONFIG.SENSORS.KEYS`;
si el vehículo no la tiene, ese gesto solo se muestra.

## Señales y fórmulas

- **Unidades**: orientación angular en grados (alpha 0…360, beta −180…180, gamma −90…90); aceleración en m/s²; `rotationRate` en grados/s (solo se muestra).
- **Ejes de pantalla** (`screenAxes`): vertical `pitch = beta, roll = gamma`; 90° `pitch = −gamma, roll = beta`; 180° `pitch = −beta, roll = −gamma`; 270° `pitch = gamma, roll = −beta`. Si la pantalla gira, se pide **recalibrar**.
- **Filtro**: exponencial `k = 0.25`; alpha se filtra sobre la diferencia circular para cruzar 359°/0° sin saltos.
- **Calibración**: 800 ms quieto (dispersión ≤ 3° en pitch/roll y ≤ 5° en alpha); neutral = media (alpha con media circular). Sin alpha (sin magnetómetro) solo se desactiva la cabina.
- **Relativo**: `Δpitch = −(pitch − neutral)`, `Δroll = roll − neutral`, `Δyaw = wrap180(alpha − neutral)`. Los signos están en `CONFIG.SENSORS.ORIENTATION.SIGNS` y **se verifican con el teléfono real** (inclinar hacia delante debe mostrar «Adelante»).
- **Histéresis** 4°: un eje activo se suelta al bajar de (zona muerta − 4°). **Dominancia** 1.6: con dos ejes activos, gana el que supera al otro por ese factor; si no, **conflicto → DETENER**. Más de 70° = postura no válida.
- **Vertical del mundo**: `up = (−cos β·sin γ, sin β, cos β·cos γ)`; `a_v = acceleration · up`. Si `acceleration` es null: gravedad estimada con paso bajas (`k = 0.1`) sobre `accelerationIncludingGravity`; solo se usa si `|g| ≈ 9.81 ± 1.5` tras 20 muestras; si no es fiable, la sacudida queda deshabilitada (no se adivina).
- **Sacudida**: fase 1 `|a_v| ≥ 5 m/s²`; el frenado (signo contrario, ≥ 60 % del umbral) debe llegar entre **100 y 300 ms**; entonces se reconoce y se **bloquea 800 ms** (el frenado y los rebotes no cuentan). Golpes < 100 ms o empujones > 300 ms se descartan.

## Seguridad del control

- Arranca **DESARMADO**; tras calibrar pasa a **LOCAL (simulación)**: muestra gesto y comando sin enviar.
- **Armar** exige calibración, catálogo, API y WSS arriba y el teléfono en **neutral**. El simulador de escritorio nunca puede armar.
- **Hombre muerto**: armado, solo se envía mientras se mantiene «Mantener para mover» (toque o barra espaciadora). Al soltarlo → DETENER y hay que volver a neutral.
- **Neutral obligatorio** al armar, al presionar «Mantener», tras una sacudida, un STOP o recalibrar.
- **Un solo movimiento activo**; las solicitudes van por el `CommandController` (DETENER prioritario, sin duplicados, sin POST por muestra: la interpretación corre a 20 Hz y solo actúa en transiciones).
- Sin datos válidos 200 ms (lecturas de más de 500 ms se consideran atrasadas) → DETENER. Conflicto → DETENER.
- WSS o API caídos con el envío armado → **ERROR**, DETENER si REST sigue accesible y **rearme manual** (no se reanuda solo ni se reproduce nada pendiente).
- Ocultar la página, cambiar de vista, abrir Señas o una DEMO → se cierra el panel y se suelta lo activo.
- **Importante**: el evento WSS prueba que la API recibió y difundió el comando, **no** que el vehículo se movió. El watchdog y la temporización de motores deben ir en el firmware; cerrar la página no garantiza detener hardware.

## Verificación con Postman

1. `POST https://drift-king.duckdns.org/auth/login` con tu correo y contraseña → copia `access_token` (dura 15 min).
2. Postman → New → WebSocket → `wss://drift-king.duckdns.org/ws/vehiculos/2?token=<access_token>` (API v1.3.1) → Connect → llega `estado_inicial`.
3. En el teléfono: CONTROL → **Sensores** → **Activar sensores** → **Calibrar** → prueba en local → **Armar envío** → mantén **Mantener** e inclina.
4. Cada gesto debe producir en Postman un `movimiento_individual` con el código de la tabla; volver a neutral produce DETENER (7). Una sacudida produce LEVANTAR_GRUA/BAJAR_GRUA y, 500 ms después, DETENER.
5. Compara vehículo, código, nombre y `timestamp` con la respuesta HTTP mostrada en el panel; anota discrepancias. No hay confirmación del dispositivo.

## Pruebas

- `tests/sensors-tests.html` — **34 unitarias** con muestras sintéticas: neutral, zona muerta, histéresis, conflicto, cruce 359°/0°, cambio de pantalla, filtro con ruido, null/NaN, fuera de rango, proyección vertical, gravedad estimada, sacudida y frenado, golpe corto, empujón largo, bloqueo, árbitro y lector de sensores (HTTPS, permisos, iOS/Android).
- `tests/sensors-harness.html` — **27 pasos de integración** con el panel real, un teléfono simulado a 60 Hz y comandos simulados (no toca la API).
- Abrir con un servidor local: `python -m http.server 8081` → `http://localhost:8081/tests/sensors-tests.html`.

## Compatibilidad

| Plataforma | Notas |
|---|---|
| Android · Chrome | Sin diálogo de permiso; `acceleration` disponible en la mayoría de equipos |
| iOS 13+ · Safari | Pide permiso con «Activar sensores» (`requestPermission`); si se niega, hay que habilitarlo en Ajustes → Safari |
| Computadora | Normalmente sin sensores: el panel lo indica y ofrece el simulador (solo local) |
| HTTP (sin HTTPS) | Los navegadores bloquean los sensores; GitHub Pages usa HTTPS |

Limitaciones: alpha puede derivar sin magnetómetro (por eso es relativo a la calibración); cerca de beta = ±90° (teléfono
totalmente vertical) gamma y alpha se vuelven inestables, así que conviene calibrar con el teléfono inclinado unos 30–60°.
