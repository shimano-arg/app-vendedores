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

### 4. React lee por una interfaz con dos orígenes: Firestore directo o API
- **Motivo:** la API agrega un salto y una llamada a función. `cartera_react_enabled` elige la
  pantalla y `cartera_api_enabled` elige el origen, así se mide cada cosa por separado.
- **Estado:** el origen que se prende en producción lo deciden las mediciones de abajo.

### 5. Guardado en el navegador: la copia local que Firestore ya mantiene
- **Motivo:** la app ya guarda localmente lo que lee. Si la copia tiene la foto de hoy, se usa y no se
  vuelve a pedir. No se crea otro lugar con datos de clientes en el dispositivo.
- **Descartado:** `localStorage` con las carteras.
