# Validar backorder al cargar: plan de implementación

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Al cargar un pedido con SKUs que el cliente ya tiene en backorder, mostrarlos y guardar cuántas unidades quedan, en una sola operación del servidor.

**Architecture:** Un módulo puro calcula filas y resultado; lo usan el servidor (decide y escribe) y la pantalla (muestra). El servidor es quien avisa: si una carga trae repetidos sin decidir responde `BO_DECISION_REQUIRED` con las filas, la pantalla junta las decisiones y reenvía la misma carga. La lista de espera usa una función nueva; los pedidos directos, "Pasar a Pendientes" y "Generar Backorder" usan `commitPedidoCF`.

**Tech Stack:** JavaScript ESM con JSDoc, Firestore, Cloud Functions v2, Vitest, Biome, esbuild.

**Spec:** `docs/superpowers/specs/2026-12-15-validar-backorder-en-carga-design.md` · **Boceto:** `docs/superpowers/specs/2026-12-15-validar-backorder-boceto.html`

## Global Constraints

- Requiere la rama `fix/backorder-descuento-doble` integrada: sin ella, entregar stock asignado descuenta dos veces.
- Solo la app en uso. No tocar `modern/`.
- `src/pure/backorder-carga.js` y `functions/core/backorder-carga.js` son idénticos byte a byte.
- Transacciones: todas las lecturas antes que las escrituras. Nunca escribir `undefined` en Firestore.
- Ninguna escritura directa nueva desde el navegador.
- Al bajar, primero lo que espera en la orden abierta, después los pedidos del más nuevo al más viejo.
- Ninguna línea se borra: a cero pasa a `cancelled` con motivo `ajuste-backorder-carga`.
- Solo se tocan líneas `state='BO'`; nunca `ASIG` ni `confirmed`.
- Textos en español rioplatense, sin jerga, en `src/pure/backorder-carga-texts.js`.
- Datos de prueba inventados. Sin push, PR, publicación ni cambio de interruptor sin autorización expresa.

## Review Focus

1. El mismo SKU escrito distinto (`fx4000fc `, minúsculas, espacios): es un repetido. (Tarea 1)
2. Un renglón en espera que mezcla unidades asignadas y sueltas: la decisión vale solo para las sueltas. (Tareas 1 y 4)
3. Se guardó pero la respuesta se perdió: reintentar devuelve lo mismo y no ajusta dos veces. (Tareas 3 y 4)
4. Campo vacío, negativo, decimal o mayor a lo posible: "Guardar" sigue deshabilitado, nunca se toma como 0. (Tarea 5)
5. Excel de más de 100 productos, casi todos repetidos: la pantalla responde y se guarda en una sola operación. (Tareas 3 y 5)

## Modelo

Por SKU: **P** backorder en pedidos, **W** demanda nueva que ya espera en la orden abierta, **X=P+W**, **Y** pide ahora, **E** entregar ahora, **Q** dejar en backorder.

```
T  = Q + E                  0 ≤ T ≤ X+Y, 0 ≤ E ≤ min(libre, X+Y)
P' = min(P, T)              se quitan P−P' de los pedidos
N  = T − P'                 demanda nueva que lleva la orden
renglón de la orden = max(E, N)
al confirmar d ≤ E:         BO nuevo = max(0, N−d); descuenta del viejo max(0, d−N)
```

`N` incluye lo que ya esperaba: la orden queda con un solo renglón por SKU. Con W=0 es la tabla del diseño.

Marca en el renglón en espera: `boCarga: { v: 1, e, n, q, qty, requestId }`. Vale si `qty` es igual a la cantidad actual del renglón menos sus unidades asignadas (suma de `asigRefs[].qtyAsignada`). W de un renglón con marca vigente es `n`; sin marca, la cantidad suelta completa.

## Archivos

| Archivo | Responsabilidad |
|---|---|
| `src/pure/backorder-carga.js` + espejo | Cálculo, validación, baja de líneas, marca |
| `src/pure/backorder-carga-texts.js` | Textos de la pantalla |
| `functions/core/backorder-carga-io.js` | Interruptor, lecturas, permisos, registro |
| `functions/core/guardar-carga-espera-core.js` | Guardar en lista de espera |
| `functions/core/commit-pedido-core.js` | Decisión en pedidos directos, espera y Generar Backorder |
| `src/domains/validar-backorder.js`, `styles/validar-backorder.css` | Pantalla |
| `index.html` | Conexión con las cargas |

**Mis decisiones de construcción:** "Consultar" no es otra función: es la respuesta de guardar sin decisiones, que no escribe nada. La idempotencia reusa `pedido_draft_locks`, ya cerrada al navegador. "Crear pedido desde Stock Asignado" no cambia: todas sus unidades son asignadas. El stock libre de la pantalla es el agregado existente; el definitivo lo decide la confirmación.

---

### Task 1: Cálculo puro

**Files:**
- Create: `src/pure/backorder-carga.js`, `functions/core/backorder-carga.js`
- Modify: `src/main.js` (exponer `window.__phase0.pure.backorderCarga`)
- Test: `tests/unit/backorder-carga.test.js`, `tests/unit/audit/backorder-carga-sync.test.js` (copiar el patrón de `absorb-bo-sync.test.js`)

**Interfaces:**
- Consumes: nada.
- Produces:
  - `normSku(v: unknown): string` (trim + mayúsculas)
  - `sueltasDe(item): number` y `marcaVigente(item): {v,e,n,q,qty,requestId}|null`
  - `calcularFilas({ pedidos, espera, nuevas, libre, excluirPedidoId? }): { repetidos: Fila[], otros: Fila[] }`; `pedidos: {id, orderNumber, createdAt, closedAt, assignedVendorUid, lines}[]`, `espera: item[]`, `nuevas: {sku, desc, qty, asignadas}[]`, `libre: Record<sku, number>`
  - `Fila = { sku, desc, p, w, x, y, libre, eInicial, asignadas, posibleDuplicado, origenes: {pedidoId, orderNumber, fecha, qty}[] }`; orígenes del más nuevo al más viejo
  - `resolver({ p, w, y, e, q, libre, puedeBajar }): { ok: true, n, qtyRenglon, quitarDePedidos } | { ok: false, motivo: 'NUMERO'|'MAXIMO'|'STOCK'|'SIN_PERMISO' }`
  - `bajarLineas(pedidos, sku, quitar, meta: {at, by, requestId}): Map<pedidoId, lines[]>` sin mutar la entrada
  - `repartirEntrega({ d, n }): { boNuevo, descontarViejo }`

- [ ] **Step 1: Escribir las pruebas**

```js
const base = { p: 45, w: 0, y: 10, libre: 100, puedeBajar: true };
it.each([
  // e, q,  n,  renglón, quitar
  [0, 20, 0, 0, 25],
  [0, 45, 0, 0, 0],
  [0, 55, 10, 10, 0],
  [0, 0, 0, 0, 45],
  [10, 35, 0, 10, 0],
  [5, 50, 10, 10, 0],
  [10, 45, 10, 10, 0],
])('45+10, entregar %i, dejar %i', (e, q, n, qtyRenglon, quitarDePedidos) => {
  expect(resolver({ ...base, e, q })).toEqual({ ok: true, n, qtyRenglon, quitarDePedidos });
});
it('lo que espera en la orden se saca antes que los pedidos', () => {
  expect(resolver({ ...base, p: 30, w: 15, e: 0, q: 30 })).toEqual({ ok: true, n: 0, qtyRenglon: 0, quitarDePedidos: 0 });
});
it.each([['', 0], [null, 0], [-1, 0], [1.5, 0], [20, NaN]])('rechaza q=%s e=%s', (q, e) => {
  expect(resolver({ ...base, q, e })).toEqual({ ok: false, motivo: 'NUMERO' });
});
it('rechaza más de X+Y, más que el stock y bajar sin permiso', () => {
  expect(resolver({ ...base, e: 0, q: 56 }).motivo).toBe('MAXIMO');
  expect(resolver({ ...base, libre: 3, e: 4, q: 40 }).motivo).toBe('STOCK');
  expect(resolver({ ...base, puedeBajar: false, e: 0, q: 44 }).motivo).toBe('SIN_PERMISO');
  expect(resolver({ ...base, puedeBajar: false, e: 0, q: 45 }).ok).toBe(true);
});
it.each([[10, 0, 0, 10], [5, 10, 5, 0], [10, 10, 0, 0], [4, 0, 0, 4], [0, 10, 10, 0]])(
  'entrega %i con demanda nueva %i', (d, n, boNuevo, descontarViejo) =>
    expect(repartirEntrega({ d, n })).toEqual({ boNuevo, descontarViejo }));
```

Además, con un cliente que tiene 30 de septiembre y 15 de noviembre:
  - `bajarLineas` de 25 deja noviembre en `state:'cancelled', qtyOpen:0, cancelReason:'ajuste-backorder-carga'` y septiembre en `qtyOpen:20` con `qtyCancelled` +10.
  - `calcularFilas` une `'fx-demo '` con `'FX-DEMO'`, suma renglones repetidos, ignora pedidos cerrados, `excluirPedidoId`, `ASIG` y `confirmed`, informa `asignadas`, y marca `posibleDuplicado` cuando `y` es igual a un origen.
  - `marcaVigente`: renglón de 15 con 5 asignadas y marca `qty:10` vale; el mismo renglón en 16 da `null`.
  - Renglón en espera con marca `{e:10,n:0,qty:10}`: `w` es 0 y `eInicial` es 10.

- [ ] **Step 2: Verlas fallar.** Run: `npx vitest run tests/unit/backorder-carga.test.js tests/unit/audit/backorder-carga-sync.test.js`. Expected: FAIL, módulo inexistente.
- [ ] **Step 3: Implementar el módulo** con las firmas de arriba, copiarlo al espejo y exponerlo en `src/main.js`. `Number('')` es 0: validar tipo número entero antes de calcular.
- [ ] **Step 4: Verlas pasar.** Mismo comando, PASS; `npm run typecheck` sin errores.
- [ ] **Step 5: Commit** `feat(backorder): cálculo de la validación al cargar`

### Task 2: Lecturas, permisos y registro del servidor

**Files:**
- Create: `functions/core/backorder-carga-io.js`
- Test: `tests/functions/backorder-carga-io.test.js`

**Interfaces:**
- Consumes: Tarea 1; `PACHI_UIDS` de `caller-role-gate.js`; `evaluatePedidoScopeInterno`, `makeGetRoleDoc` de `interno-scope.js`.
- Produces:
  - `leerModo(fbDb): Promise<'apagado'|'pantalla'|'exigir'>` desde `app_config/backorder_carga.modo`
  - `leerPedidosCliente(tx, fbDb, cardCode): Promise<pedido[]>`
  - `leerLibre(tx, fbDb, skus): Promise<Record<sku, number>>` = depósito 11 de `stock_snapshot.warehouseBreakdown` (texto JSON u objeto) menos `stock_snapshot_app.asigBySkuApp`, mínimo 0
  - `puedeBajar({ auth: {uid, role}, pedidos, getRoleDoc }): Promise<boolean>`; `pedidos` son los que tienen ese SKU en backorder
  - `validarDecisiones({ filas, decisiones, otros, permisos }): { ok: true, resueltas } | { ok: false, errorCode: 'BO_DECISION_REQUIRED'|'BO_DECISION_STALE'|'BO_DECISION_INVALID', skus }`
  - `decisiones: {sku, e, q, xVisto}[]`, `otros: {sku, q, xVisto}[]`
  - `armarRegistro(...)`: documento de `operations_log` con `type:'backorder_carga'`, `userUid`, `cardCode`, `via`, `requestId`, `cambios: {sku,x,y,e,q,quitado:{pedidoId,unidades}[]}[]`

- [ ] **Step 1: Escribir las pruebas.** Modo ausente, inválido o con error de lectura → `'apagado'`. Permisos:

| Rol | Pedidos | Puede bajar |
|---|---|---|
| admin, gerente | cualquiera | sí |
| vendedor | todos con `assignedVendorUid` propio, aunque `ownerUid` sea otro | sí |
| vendedor | alguno ajeno o sin vendedor | no |
| vendedor en `PACHI_UIDS` | propios | no |
| interno | todos en su alcance / alguno fuera | sí / no |

  `validarDecisiones`: falta un SKU → `BO_DECISION_REQUIRED` con ese SKU; `xVisto` distinto de `x` → `BO_DECISION_STALE`; `e` mayor que el libre actual → `BO_DECISION_STALE`; bajar sin permiso → `BO_DECISION_INVALID`; `otros` con `q > x` → `BO_DECISION_INVALID`.
- [ ] **Step 2: Verlas fallar.** Run: `npx vitest run tests/functions/backorder-carga-io.test.js`. Expected: FAIL.
- [ ] **Step 3: Implementar** las funciones con esas firmas.
- [ ] **Step 4: Verlas pasar.** Mismo comando, PASS.
- [ ] **Step 5: Commit** `feat(backorder): lecturas y permisos de la validación`

### Task 3: Guardar en lista de espera

**Files:**
- Create: `functions/core/guardar-carga-espera-core.js`
- Modify: `functions/index.js` (exportar `guardarCargaEsperaCF`, mismo envoltorio que `adjustBackorderCF`, 512MiB, 60 s)
- Test: `tests/functions/guardar-carga-espera-core.test.js`

**Interfaces:**
- Consumes: Tareas 1 y 2; `mergeLinesFromOrders`, `dedupeLinesByCode` de `unificar-ordenes.js`; `findOpenWaitlistsForClient` de `open-waitlists.js`.
- Produces: `guardarCargaEsperaCore({fbDb, now, getRoleDoc?}, { requestId, orden, sourceLabel, decisiones?, otros?, unificarCon?, excluirPedidoId? }, {uid, email, role})` que devuelve
  - `{ ok: true, waitlistId: string|null, unified, targetOrderNumber?, absorbedOrderNumbers, sinOrden }`
  - `{ ok: false, errorCode: 'UNIFICAR_REQUERIDO', data: { waitlistId, orderNumber, otras } }`
  - `{ ok: false, errorCode: 'BO_DECISION_REQUIRED'|'BO_DECISION_STALE', data: { clientName, repetidos, otros, puedeBajar: Record<sku, boolean> } }`

- [ ] **Step 1: Escribir las pruebas** con la base simulada de `commit-pedido-asig-bo-coalesce.test.js`:
  - Sin repetidos: crea la orden igual que hoy, sin marca.
  - Repetido sin decidir: `BO_DECISION_REQUIRED` y **cero escrituras**.
  - 45+10, `e:0,q:20`, único producto: noviembre cancelada, septiembre en 20, `sinOrden:true`, sin orden creada, un registro.
  - 45+10, `e:10,q:35`: pedidos intactos en 45; renglón de 10 con marca `{e:10,n:0,q:35,qty:10}`.
  - Orden abierta: primero `UNIFICAR_REQUERIDO`; con `unificarCon` unifica, conserva número, vendedor y `asigRefs`, deja un renglón por SKU (asignadas + `qtyRenglon`) y consume las sobrantes.
  - `otros` baja un SKU que no está en la carga.
  - Mismo `requestId` dos veces: misma respuesta, un solo ajuste.
  - Otra persona cambió el backorder: `BO_DECISION_STALE`, cero escrituras.
  - `excluirPedidoId`: las líneas de ese pedido no cuentan.
  - Cliente sin código: crea sin preguntar.
  - 150 productos repetidos en 40 pedidos: una sola transacción y una escritura por pedido.
  - `ownerUid` y `ownerEmail` salen de `auth`, aunque la carga traiga otros.
- [ ] **Step 2: Verlas fallar.** Run: `npx vitest run tests/functions/guardar-carga-espera-core.test.js`. Expected: FAIL.
- [ ] **Step 3: Implementar.** Orden dentro de la transacción: cierre `pedido_draft_locks/espera_{requestId}`, órdenes en espera, `revision_waitlist_locks/{cardCode}`, pedidos, stock; calcular; escribir. Campos aceptados de `orden`: los que hoy arman las cuatro cargas de `index.html`; descartar el resto. Fechas con hora del servidor. Actualizar el cierre de §42 como `move-pedido-to-waitlist-core.js`.
- [ ] **Step 4: Verlas pasar.** Mismo comando, PASS.
- [ ] **Step 5: Commit** `feat(backorder): guardar carga en espera con decisión`

### Task 4: Decisión dentro de la confirmación

**Files:**
- Modify: `functions/core/commit-pedido-core.js`
- Test: `tests/functions/commit-pedido-backorder-carga.test.js`

**Interfaces:**
- Consumes: Tareas 1 y 2; la marca `boCarga` que escribe la Tarea 3.
- Produces: `payload.boCarga?: { version: 1, decisiones, otros }`. `version` avisa que la pantalla sabe preguntar. Error `BO_DECISION_REQUIRED|BO_DECISION_STALE` con el mismo `data` de la Tarea 3. Éxito sin pedido: `{ ok: true, pedidoId: null, sinPedido: true }`.

Cuándo se pregunta por un SKU repetido con unidades sueltas y sin marca vigente en `waitlistOrigenId`:

| Modo | `payload.boCarga` ausente | presente |
|---|---|---|
| apagado | no | no |
| pantalla | no; registra `backorder_carga_sin_decision` | sí |
| exigir | sí | sí |

- [ ] **Step 1: Escribir las pruebas**
  - Las seis celdas de la tabla. Con `apagado`, el resultado es idéntico al actual.
  - Marca `{e:10,n:0}`, stock 10: confirma 10 y el backorder pasa de 45 a 35.
  - Marca `{e:5,n:10}`, stock 20: confirma **5**, total en backorder 50 y no dispara `STOCK_CHANGED`.
  - Marca `{e:10,n:0}`, stock 4: confirma 4, total en backorder 41.
  - Marca con cantidad editada: vuelve a preguntar.
  - Renglón con 5 asignadas y 10 sueltas marcadas `{e:0,n:10}`: confirma 5 y el backorder viejo no baja.
  - Directo 45+10 `e:0,q:20`: baja a 20, sin pedido, `sinPedido:true`.
  - Directo 45+10 `e:10,q:20`: confirma 10 y quedan 20.
  - `manual_backorder` con `q:55`: acepta `linesPrebuilt` por 10; si suman otra cosa que `n`, `BO_DECISION_STALE`.
  - Mismo `draftId` dos veces, también con `sinPedido`: un solo ajuste.
  - Si el pedido se rechaza por otro motivo, el backorder no cambia.
- [ ] **Step 2: Verlas fallar.** Run: `npx vitest run tests/functions/commit-pedido-backorder-carga.test.js`. Expected: FAIL.
- [ ] **Step 3: Implementar.** Adelantar la lectura de la orden de origen al bloque de lecturas. Tope de lo confirmado = asignadas + `e`. BO nuevo y descuento del viejo salen de `repartirEntrega`. Las bajas entran en `pendingPedidoWrites` y en la copia que recibe `computeBoAbsorption`, para que haya una sola escritura por pedido. El BO elegido no cuenta en `computeDiffVsClient`.
- [ ] **Step 4: Verlas pasar** junto con las existentes. Run: `npx vitest run tests/functions/commit-pedido*.test.js tests/unit`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(backorder): decisión al confirmar`

### Task 5: La pantalla

**Files:**
- Create: `src/domains/validar-backorder.js`, `styles/validar-backorder.css`, `src/pure/backorder-carga-texts.js`
- Modify: `index.html` (hoja de estilo), `src/main.js`
- Test: `tests/unit/validar-backorder-estado.test.js`

**Interfaces:**
- Consumes: `resolver` y `Fila` de la Tarea 1; `data` de la Tarea 3.
- Produces:
  - `window.abrirValidarBackorder(data, opts?: { sinEntrega?: boolean, previas?: decisiones }): Promise<{ decisiones, otros } | null>`; `null` es "Volver al pedido"
  - Puras, en el mismo archivo: `estadoInicial(data, previas)`, `cambiar(estado, sku, {e?, q?})`, `desestimarTodas(estado)`, `resumen(estado): { faltan, antes, despues, puedeGuardar }`, `salida(estado)`

- [ ] **Step 1: Escribir las pruebas del estado**
  - Al abrir: `faltan` es la cantidad de repetidos y `puedeGuardar` es `false`.
  - Escribir 20 en 45+10: decidido, `antes:45`, `despues:20`.
  - `''`, `'-1'`, `'1,5'`, `'56'`: sin decidir, `puedeGuardar:false`.
  - `e:10` propone `q:35`; si `q` ya fue escrito a mano, no se pisa.
  - `desestimarTodas`: cada repetido en `e:0,q:x`.
  - Sin permiso: 44 no se acepta, 45 sí, y los otros productos son solo lectura.
  - `previas` tras un `STALE`: conserva solo las filas cuyo `x` no cambió.
- [ ] **Step 2: Verlas fallar.** Run: `npx vitest run tests/unit/validar-backorder-estado.test.js`. Expected: FAIL.
- [ ] **Step 3: Implementar** estado y vista según el boceto y la sección "La pantalla" del diseño. Textos del cliente y del producto con `textContent`. `role="dialog"`, foco inicial en el primer campo, Escape equivale a volver, teclado numérico en celular, botones de 44 px. Los "otros productos" se dibujan recién al desplegar.
- [ ] **Step 4: Verlas pasar** y mirar en Chrome a 390 y 1280 px, con 1 y con 150 repetidos: sin desborde horizontal y con el pie siempre visible.
- [ ] **Step 5: Commit** `feat(backorder): pantalla de validación`

### Task 6: Conectar la lista de espera

**Files:**
- Modify: `index.html`: `_createOrUnifyWaitlistPayload` y sus cargas por Excel, a mano, desde borrador y "volver a espera"
- Test: `tests/unit/validar-backorder-espera.test.js`

**Interfaces:**
- Consumes: `guardarCargaEsperaCF` (Tarea 3), `abrirValidarBackorder` (Tarea 5).
- Produces: `window._guardarCargaEspera(payload, sourceLabel, opts?)` con la misma forma de respuesta que hoy (`docRef, unified, cancelled, absorbedOrderNumbers, targetOrderNumber`) más `sinOrden`.

- [ ] **Step 1: Escribir las pruebas** con función y pantalla simuladas: modo `apagado` usa el camino actual; `UNIFICAR_REQUERIDO` muestra la misma pregunta de hoy y, si se cancela, no guarda; `REQUIRED` abre la pantalla y reenvía con el **mismo** `requestId`; `STALE` la reabre con `previas`; volver devuelve `cancelled:true`; error de red avisa, no escribe directo y conserva la carga; `opts.batch` (Stock Asignado) sigue por el camino actual.
- [ ] **Step 2: Verlas fallar.** Run: `npx vitest run tests/unit/validar-backorder-espera.test.js`. Expected: FAIL.
- [ ] **Step 3: Implementar.** El modo se lee una vez al iniciar sesión; si no se puede leer, vale `apagado`. "Volver a espera" pasa `excluirPedidoId`. Con `sinOrden`, cada carga limpia su borrador, no sube el Excel ni agrega una orden local, y avisa: "No quedó nada nuevo para cargar. El backorder se actualizó".
- [ ] **Step 4: Verlas pasar.** Mismo comando y `npx vitest run tests/unit`, PASS.
- [ ] **Step 5: Commit** `feat(backorder): validar al cargar en espera`

### Task 7: Conectar pedidos directos, Pendientes y Generar Backorder

**Files:**
- Modify: `index.html`: `_tryCommitPedidoCF`, `doConfirmPedido`, `_gbConfirmar`; quitar `_boEntry*`, `#bo-entry-counter` y el enriquecimiento de `boEntryResolved`
- Modify: `src/main.js` y `src/pure/l_bo_entry_texts.js`: quitar solo lo que queda sin uso; "Excel idéntico" se conserva
- Test: `tests/unit/validar-backorder-confirmar.test.js`

**Interfaces:**
- Consumes: Tareas 4 y 5.
- Produces: `docData._boCarga`, que viaja como `payload.boCarga`.

- [ ] **Step 1: Escribir las pruebas:** con modo activo siempre viaja `boCarga.version:1`; `REQUIRED` abre la pantalla y reenvía con el mismo `draftId`; volver deja el borrador intacto; con modo activo, un error de red **no** usa el guardado directo de respaldo; `sinPedido` limpia el borrador sin agregarlo a Pendientes; "Generar Backorder" abre con `sinEntrega:true`, rearma sus renglones por `n` y omite los que quedan en 0.
- [ ] **Step 2: Verlas fallar.** Run: `npx vitest run tests/unit/validar-backorder-confirmar.test.js`. Expected: FAIL.
- [ ] **Step 3: Implementar** esos cambios. El control viejo del servidor (`UNRESOLVED_BO_ENTRY_ROWS`) queda para versiones anteriores de la app.
- [ ] **Step 4: Verlas pasar.** Run: `npx vitest run tests/unit tests/functions`, `npm run typecheck`, `npm run lint`, `npm run build`. Expected: PASS, salvo las pruebas que ya fallaban por módulos no instalados (`@google-cloud/bigquery`, `firebase-admin`).
- [ ] **Step 5: Commit** `feat(backorder): validar al confirmar y en Generar Backorder`

### Task 8: Prueba completa y entrega

**Files:**
- Modify: `index.html` y `sw.js` (versión)
- Test: `tests/functions/backorder-carga.emulator.test.js`

- [ ] **Step 1: Prueba con emulador:** dos guardados simultáneos del mismo cliente dejan un solo ajuste y una sola orden abierta; carga → decidir `e:10,q:35` → confirmar deja 35.
- [ ] **Step 2: Correrla.** Run: `npm run test:functions`. Expected: PASS. Si el emulador no está disponible, informarlo; no darla por hecha.
- [ ] **Step 3: Recorrer con datos inventados**, en celular y escritorio, las seis entradas: a mano, Excel, borrador, volver a espera, pedido directo, Generar Backorder.
- [ ] **Step 4: Subir versión y commit** `chore: versión con validación de backorder`
- [ ] **Step 5: Pedir autorización al propietario** para publicar, en este orden: funciones con modo `apagado`, pantalla, modo `pantalla`, y `exigir` cuando ya no queden cargas `backorder_carga_sin_decision`.

**Límite conocido:** una versión vieja de la app puede crear una orden en espera sin preguntar, porque ese guardado es directo. En `exigir`, esa orden se frena al confirmar.
