# Migración de la app al stack nuevo

Una sola app. Cada sección pasa de JavaScript dentro de `index.html` a TypeScript, React y una API
con Hono, sin app paralela. La versión nueva convive con la vieja y se elige con un interruptor en
`app_config/feature_flags`, apagado por defecto. Los datos siguen en Firestore, en el mismo lugar y
con el mismo formato.

## Primera pieza: Análisis de Cartera

| Paso | Qué entrega | Control ejecutable |
|---|---|---|
| 1. TypeScript | Proceso de las 4 AM, filtros y formato | La versión congelada en JavaScript y la nueva dan la misma salida (`tests/unit/cartera/paridad-*.test.js`) |
| 2. API | `GET /v1/cartera` y `GET /v1/cartera/:vendedor`, interruptor `cartera_api_enabled` | Cada rol contra su cartera, una ajena y sin sesión, en el emulador, comparado con `firestore.rules` |
| 3. Pantalla | React, interruptor `cartera_react_enabled` | Vieja y nueva con los mismos datos: capturas píxel a píxel, HTML resultante, Excel, tiempo y KB |
| 4. Limpieza | Sacar la versión vieja | **Pendiente.** Después de 14 días sin diferencias y con aprobación |

## Dónde vive cada cosa

- `src/shared/<seccion>/`: lógica común en TypeScript. No conoce Hono, React ni Firebase. La usan la
  pantalla y el servidor.
- `functions/src/`: código TypeScript del servidor. `npm run build` lo compila con esbuild a
  `functions/compilado/`, que **se guarda en el repo**, igual que `app.bundle.js`.
- `src/react/<seccion>/`: pantallas en React. Salen a `chunks/`.

## Decisiones

Las decisiones 4 a 7 son de los pasos 2 y 3: valen cuando se unan esos PR.

### 1. El resultado compilado de `functions/` se guarda en el repo
- **Motivo:** el despliegue instala solo las dependencias de `functions/` y publica lo que hay en el
  repo; no compila. Es la misma regla que ya siguen `app.bundle.js` y `chunks/`. Una prueba compila
  de nuevo y falla si lo guardado quedó viejo.
- **Descartado:** compilar en el despliegue (obliga a tocar el workflow y `firebase.json`); ejecutar
  `.ts` directo en Node 22 (depende de la versión exacta del servidor).

### 2. Código común en `src/shared/`, sin paquete aparte
- **Motivo:** esbuild lo incluye en cada salida. No hace falta workspace ni publicar nada.
- **Descartado:** reusar `modern/packages/shared` como dependencia: usa pnpm, zod y otro esquema de
  roles y datos. De `modern/` se toma el estilo de rutas de Hono, no el paquete.

### 3. La decisión vieja/nueva se toma dentro del chunk `cartera-vendor`
- **Motivo:** el paquete principal está a unos 7 KB de su límite. Ese chunk ya se carga al abrir
  Cartera y tiene que estar igual, porque es la pantalla de respaldo.
- **Descartado:** decidir en `main.js` o `index.html` (suma peso al arranque de todos).

### 4. React lee Firestore directo; la API queda hecha y apagada
- **Motivo:** la pantalla actual lee un documento sin pasar por una función. Con la API se suma una
  llamada y, cuando la función está fría, entre 1,6 y 2,3 s (7 de 21 llamadas recientes a otra función
  de la app; en caliente, menos de 20 ms). Tener una instancia siempre prendida cuesta plata y está
  descartado. Tampoco ahorra lecturas: la API lee el rol y el documento, igual que las reglas.
- `cartera_react_enabled` elige la pantalla y `cartera_api_enabled` elige el origen, así cada cosa se
  mide y se apaga por separado. La API sirve para secciones que hoy sí llaman funciones.
- **Descartado:** solo API (más lenta); solo Firestore sin API (no deja probada la base para lo que
  sigue).

### 5. Guardado en el navegador: la copia local que Firestore ya mantiene
- **Motivo:** la app ya guarda localmente lo que lee. Si la copia es la foto vigente, se usa y no se
  vuelve a pedir. No se crea otro lugar con datos de clientes en el dispositivo.
- La foto vigente se calcula en hora argentina: antes de las 4 rige la de ayer.
- Si la foto se rehace el mismo día, `cartera_foto_minima` en `feature_flags` (fecha y hora) hace que
  todos vuelvan a pedirla.
- **Descartado:** `localStorage` con las carteras; refrescar siempre de fondo (repite lecturas).

### 6. Interruptor para un solo usuario
- `cartera_react_enabled` acepta `true`, `false` o una lista de uid. Cualquier otro valor es apagado.
- Se lee la copia local que la app ya pidió al entrar (no demora) y se refresca de fondo. Si el
  refresco dice "apagado", vuelve a la pantalla vieja en esa misma apertura.

### 7. Los archivos de React no se bajan al instalar la app
- **Motivo:** la lista de `sw.js` se baja entera en cada versión, para todos. Los de React van en una
  lista aparte del mismo archivo y se guardan la primera vez que se usan.
- **Consecuencia:** sin señal y sin haber abierto antes la pantalla nueva, se abre la vieja.

## Objeciones de los críticos y qué cambió
- La API no llena la copia local ni funciona sin señal: queda apagada (decisión 4).
- La lista de vendedores baja la colección completa y después se vuelve a pedir el documento elegido:
  la pantalla nueva usa una sola carga para las dos cosas.
- Una respuesta demorada de la pantalla vieja puede escribir sobre la nueva: cada apertura lleva un
  número y lo atrasado se descarta.
- Un archivo de React colgado no avisa error: hay un tiempo máximo y se abre la vieja.
- Una corrida nocturna vacía figura como buena: el control posterior compara cantidades contra la
  vista, no mira solo el estado.

## Vuelta atrás
| Qué | Cómo |
|---|---|
| Pantalla nueva o API | Apagar su interruptor |
| Proceso de las 4 AM | Revertir el PR y desplegar de nuevo solo esa función |
| Filtros, formato o textos de la pantalla vieja | Revertir el PR (publica solo) |

No hay cambio de formato ni de lugar de los datos: volver atrás no requiere migrar nada.

## Mediciones
| Medida | Antes | Después | Cómo |
|---|---|---|---|
| Lectura de BigQuery por corrida | 1.005,6 MiB | 1.005,6 MiB | Simulación de la misma consulta |
| Cálculo de la foto | Menos de 20 ms | Menos de 20 ms | Mismas filas reales |
| Escrituras por corrida | 1 por vendedor | 1 por vendedor | Operaciones comparadas una por una |
| Lecturas por corrida | 1 por vendedor | 1 por vendedor | Ídem |
| Duración del proceso de las 4 AM | 9,5 s | Pendiente de la primera corrida real | Registro de la función |

Las escrituras no se pueden reducir: los "días sin compra" cambian todos los días en cada cliente.
