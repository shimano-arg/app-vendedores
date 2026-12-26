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

Las decisiones 4 a 8 son de los pasos 2 y 3: valen cuando se unan esos PR.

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
- La decisión queda anotada en el equipo, por usuario. Al abrir se usa la anotada, sin esperar, y los
  interruptores se releen cuando ya llegaron los datos: Firestore atiende de a una lectura y esperarlos
  demoraba la lista.
- **Consecuencia:** al prenderlo, cada uno ve la nueva desde su segunda visita. Al apagarlo, la próxima
  apertura muestra la nueva un momento y vuelve sola a la vieja; con la app abierta tarda hasta 10 minutos
  en enterarse.
- Al cambiar la sesión se empieza de cero, con las dos pantallas.

### 7. React se guarda una vez y la primera apertura usa la pantalla vieja
- **Motivo:** bajar React al abrir hacía esperar más del doble la primera vez. Como las dos
  pantallas son iguales, si React todavía no está guardado se abre la vieja y se baja de fondo.
- React va en un cache propio, con la versión en el nombre del archivo: no se vuelve a bajar con cada
  versión de la app. La pantalla (5 KB) va con el resto de los archivos.
- **Descartado:** bajarlo al instalar la app (67 KB para todos, usen Cartera o no).
- **Consecuencia:** al cambiar la versión de React hay que cambiar el nombre en `build.js`, `sw.js` y
  `selector.ts`. Una prueba lo exige.

### 8. Los archivos de Cartera van sin mapa de código adentro
- **Motivo:** el mapa se saca al publicar, así que en el repo solo sumaba peso contra el límite de
  2 MB de `chunks/`.

## Objeciones de los críticos y qué cambió
- La API no llena la copia local ni funciona sin señal: queda apagada (decisión 4).
- La lista de vendedores baja la colección completa y después se vuelve a pedir el documento elegido:
  la pantalla nueva usa una sola carga para las dos cosas.
- Una respuesta demorada de una pantalla puede escribir sobre la otra: se decide una sola vez por carga
  de la página, y al volver a la vieja se desmonta la nueva antes de llamarla.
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

### Pantalla
Red de celular (80 ms, 5 Mbps), datos inventados en el emulador, desde que se toca el botón hasta que la
lista queda dibujada (`scripts/migracion/medir-cartera.mjs`). Formato: hoy → React.

| Caso | Velocidad de PC | Celular lento (procesador 4 veces más lento) |
|---|---|---|
| Vendedor, primera vez (abre la vieja) | 0,19 → 0,20 s | 1,6 → 1,6 s |
| Vendedor, ya usada varias veces | sin medir | 1,5 → 1,8 a 2,1 s |
| Vendedor, primera del día | 0,19 → 0,29 s | 1,6 → 2,2 a 2,4 s |
| Administrador, otra visita | 0,33 → 0,36 s | 2,3 → 2,9 s |

| Medida | Hoy | React |
|---|---|---|
| Carteras leídas, vendedor | 1 por visita | 1 en la primera del día, 0 después |
| Carteras leídas, administrador | 8 por visita | 7 en la primera del día, 0 después (esto último, por prueba unitaria) |
| KB de código | 0 | 67, una sola vez y de fondo |
| Llamadas a funciones | 0 | 0 |

**La condición de velocidad no se cumple en celulares lentos: la pantalla no se publica así.** El costo
que queda es preparar React (unos 0,4 s de procesador lento), que se paga una vez por carga de la página:
reabrir Cartera ya no lo paga, y otra pantalla en React tampoco. Se probó pedir los datos antes que React,
no esperar los interruptores y releerlos al final; cada cosa bajó el tiempo, pero no alcanza.

**Opción que queda:** preparar React cuando la app está quieta, solo para quien tenga la pantalla prendida.
Necesita un cambio chico fuera de Cartera y va contra "React se carga al abrir Cartera": espera decisión.

### Diseño
116 capturas (computadora y celular; cada filtro, cada orden, buscador, sin resultados, cargando, error,
sin foto) y el Excel celda por celda: sin diferencias (`scripts/migracion/comparar-cartera.mjs`). Cambio de
sesión, red lenta y fallas, en Chrome: `scripts/migracion/casos-cartera.mjs`.

Las escrituras del proceso no se pueden reducir: los "días sin compra" cambian todos los días en cada cliente.

## Pendientes de Cartera
- Si la consulta nocturna devuelve cero filas, que falle sin escribir ni borrar y quede la foto anterior.
  Va en un cambio aparte, después de la primera corrida real: así esa corrida prueba solo el paso a
  TypeScript.
- Paso 4: sacar la pantalla vieja y sus scripts de comparación. Después de 14 días sin diferencias y con
  aprobación.

## Segunda pieza: Mercado Libre (plan, sin programar)

### Por qué esta
- Se queda en Firestore: lee cinco colecciones que ya llena otro proceso. No espera tablas de BigQuery ni
  Postgres.
- Solo lee: no toca pedidos, stock ni SAP. Si algo falla, no se rompe ningún dato.
- Ya es un archivo aparte que se carga al abrirla, igual que Cartera, así que sirve el mismo mecanismo
  para elegir, volver a la vieja y comparar.
- Tiene de dónde ahorrar: hoy baja las cinco colecciones completas en cada carga, aunque se mire una sola
  pestaña.

**En contra:** la ve muy poca gente, así que mejora poco el día a día de los vendedores. Sirve para dejar
probado el camino con riesgo mínimo antes de una pantalla que escriba datos.

**Descartadas:** los tableros de ventas y Forecast (esperan tablas de BigQuery); Rendiciones, Visitas y
Rutas (escriben datos y usan fotos o trabajo sin señal: conviene llegar con más práctica); Campañas (chica,
pero escribe); Master Clientes (no se toca).

### Pasos
| Paso | Qué | Control ejecutable |
|---|---|---|
| 1 | Pasar a TypeScript, en `src/shared/meli/`, el filtro de productos, el orden de alertas y ranking y los avisos de datos viejos | Copia congelada contra la nueva, con los casos límite |
| 2 | Pantalla en React con las mismas cuatro pestañas; interruptor `meli_react_enabled` | Capturas píxel a píxel de cada pestaña, filtro y buscador |
| 3 | Pedir cada colección recién al abrir su pestaña y no repetirla mientras `meli/state` no cambie | Lecturas, KB y tiempo, antes y después, con la misma prueba |
| 4 | Sacar la vieja, después de 14 días sin diferencias y con aprobación | |

### Qué hay que cuidar
- Los títulos de publicaciones y los nombres de vendedores vienen de afuera. React los escapa solo: no usar
  `dangerouslySetInnerHTML` y validar que los enlaces sean `https`.
- Lo que hoy es genérico en `src/react/cartera/selector.ts` (elegir, tiempo máximo, volver a la vieja) se
  separa recién acá, con dos casos reales a la vista.
- No lleva API: la pantalla lee Firestore con los permisos de hoy, por lo mismo que Cartera.
