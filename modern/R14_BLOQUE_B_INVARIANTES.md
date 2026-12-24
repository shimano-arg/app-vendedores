# R14 §10 Bloque B — Invariantes del dominio transaccional

**Scope**: `modern/` (Next.js + Hono + Postgres 16). Equivalencia conceptual con el legacy (Firestore + Cloud Functions + SAP SL).

Este documento inventaria los invariantes que el dominio transaccional debe preservar. Se derivan de grepear el legacy (`index.html`, `functions/core/`, `src/pure/*.js`) y de los proyectos ya cerrados (ver referencias al final). Cada invariante se traduce a un test unitario concreto en `apps/api/__tests__/invariants/`.

Los nombres de columnas usan snake_case (SQL). El código TypeScript usa camelCase vía mapper manual en los repositorios, igual que Bloque A.

---

## I1 — ASIG consumido reduce stock disponible

Al confirmar un pedido con líneas marcadas `origen='asig'` (asignadas por admin), el stock disponible del SKU en depósito `11` (default dep de reparto) se decrementa en la cantidad asignada, atómicamente con la confirmación del pedido.

**Operacionalización**:
- `UPDATE stock_snapshots SET libre = libre - $qty, reservado = reservado + $qty WHERE sku=$sku AND deposito=$dep`.
- Dentro de la misma transacción PG que inserta en `stock_asignado` y actualiza `pedidos.state`.
- Si `libre < qty`, la transacción aborta con `insufficient_stock_for_asig` (el admin debe liberar o dividir).

**Fuente legacy**: `functions/core/release-asig-core.js` + `functions/core/asig-invariant.js` + `src/pure/pedido-split.js:78` (`getDisp`).

---

## I2 — Pedido `confirmed` reserva stock o genera backorder

Al transicionar un pedido de `pending → confirmed`:

- Si `getDisp(sku) >= cantidad_pedida` → línea queda `confirmed` y el stock se mueve a `reservado`.
- Si `getDisp(sku) < cantidad_pedida` y `getDisp(sku) > 0` → **split** en 2 líneas:
  - una `{cantidad: disp, state: 'confirmed'}` reserva stock,
  - una `{cantidad: qty - disp, state: 'backorder'}` genera BO (no reserva).
- Si `getDisp(sku) === 0` → línea entera queda `backorder`, 0 reserva.

**Operacionalización**:
- Tabla `pedido_lineas_r14.estado` enum `('pending','confirmed','backorder','asig','invoiced','cancelled','recycled')`.
- La transacción de confirm computa `getDisp` por SKU (SELECT FOR UPDATE del snapshot) y aplica split.

**Fuente legacy**: `src/pure/pedido-split.js` (`splitPedidoLine`) + `project_backorder_split_line_bug.md` (política confirmada por Mariano 2026-08-24).

---

## I3 — Lista de Espera NO reserva stock

La waitlist es una **pre-carga** del vendedor que no compromete inventario. Solo líneas en estado `confirmed` o `asig` reservan stock. Una revisión en `waitlist` con 100 unidades y SKU en stock no decrementa `stock_snapshots.libre` hasta que un pedido materializado se confirme.

**Operacionalización**:
- Tabla `waitlist_items` separada de `pedido_lineas_r14`.
- Al materializar waitlist → pedido, se ejecuta la misma transacción de confirm (I2).

**Fuente legacy**: `project_lista_espera_no_compromete.md` (regla v974 2026-09-17) + `functions/core/open-waitlists.js`.

---

## I4 — Reparto consume stock asignado, no vende

El reparto es un movimiento logístico (depósito → camión → cliente). Decrementa `stock_asignado.qty_pendiente` pero **no** emite factura, no interactúa con SAP Service Layer, no cambia `pedidos.state` a `invoiced`.

**Operacionalización**:
- `UPDATE stock_asignado SET qty_entregada = qty_entregada + $n` dentro de la transacción de reparto.
- El pedido padre sigue en `confirmed` o `asig`; pasa a `invoiced` sólo cuando SAP devuelve un `doc_num` vía el writer legacy `onPedidoConfirmedSendToSap`.

**Fuente legacy**: `functions/core/reparto-core.js` + `functions/core/reparto-transito-core.js`.

---

## I5 — Transaction boundary: pedido + líneas + reserva stock son atómicos

La creación o confirmación de un pedido escribe `pedidos` + N× `pedido_lineas_r14` + 0..N× `stock_asignado` + 0..N× `backorder_items` dentro de una ÚNICA `BEGIN ... COMMIT`.

**Operacionalización**:
- `db.transaction().execute(async (trx) => { ... })` en Kysely.
- Cualquier fallo revierte todas las filas.

**Fuente legacy**: `functions/core/commit-pedido-core.js` + `project_order_number_counter.md` (precedente del fix v913 con `runTransaction`).

---

## I6 — Idempotencia por `order_number` + `sync_batch_id`

Dos `POST /pedidos` consecutivos con el mismo `orderNumber` o `syncBatchId` no crean dos pedidos: el segundo devuelve el mismo `id` y `201` (o `200` idempotente, documentado en el swagger).

**Operacionalización**:
- `UNIQUE (order_number)` con `WHERE order_number IS NOT NULL` en `pedidos_r14`.
- Al `INSERT ... ON CONFLICT (order_number) DO UPDATE SET updated_at=NOW() RETURNING id`.

**Fuente legacy**: `functions/core/commit-pedido-core.js` (función `reserveNextOrderNumber` con `runTransaction`) + `project_order_number_counter.md`.

---

## I7 — Único source of truth: pedidos + líneas

No hay doble escritura de pedidos en dos colecciones distintas. `pedidos_r14` y `pedido_lineas_r14` son las únicas tablas que almacenan estado de pedido. Views BQ y SAP son réplicas de lectura.

**Operacionalización**:
- Prohibido crear una tabla paralela `pedidos_bk`, `pedidos_v2`, etc.
- El writer SAP legacy (`onPedidoConfirmedSendToSap`) permanece en Firestore y NO se duplica en el API Hono. Bloque B emite solo un `NOTIFY pedidos_r14_channel` con el `id`; la responsabilidad del SAP sync queda en legacy hasta que el R14 complete migración.

**Fuente legacy**: `project_bo_migration_100_app.md` (2026-08-28, app fuente de verdad).

---

## I8 — BO cuando `getDisp(sku) < cantidad`

Ver I2. Ya documentado arriba — lo dejamos como invariante separado para test de edge cases:
- `getDisp = 0` → 100% backorder.
- `getDisp = qty` → 100% confirmed.
- `0 < getDisp < qty` → split.

---

## I9 — ASIG cuando admin asigna manualmente

El estado `asig` NO es resultado automático del split por disponibilidad. Es un movimiento **manual** del admin que:
1. Toma N unidades del `libre` de un SKU.
2. Las clava a un pedido específico.
3. Decrementa `libre` e incrementa `reservado` por esas N unidades.
4. Marca la línea del pedido con `origen='asig'` y asocia `stock_asignado.pedido_id`.

**Operacionalización**:
- Endpoint `POST /asig/assign` (requiere `role=admin`) separado del flujo de confirm.
- Fallar si `libre < qty` (no auto-split; el admin decide).

**Fuente legacy**: `functions/core/asig-transitions-core.js` + `project_feat_unificar_lineas_asig_2026-10-20.md`.

---

## I10 — Permisos: vendedor NO confirma pedido de otro vendedor

Mismo patrón doble-check de Bloque A:
- Middleware `requireAuth` + `assertVendorScope`.
- Repo valida de nuevo: `WHERE vendedor_id = $auth.vendorKey` en la query de UPDATE, aún si el handler "olvida" el gate.
- Admin puede confirmar cualquiera.

**Operacionalización**:
- `updatePedidoState(pedidoId, newState, { byVendorKey, isAdmin })` → `UPDATE ... WHERE id=$1 AND (vendedor_id=$2 OR $3=true)`.

**Fuente legacy**: `project_pachi_vde_proxy.md` (patrón VDE proxy mantiene `vendedor_id`) + Bloque A `pedidos.repository.ts`.

---

## Referencias legacy

Ficheros grepeados:
- `functions/core/commit-pedido-core.js`
- `functions/core/asig-invariant.js`
- `functions/core/asig-transitions-core.js`
- `functions/core/release-asig-core.js`
- `functions/core/reparto-core.js`
- `functions/core/reparto-transito-core.js`
- `functions/core/move-pedido-to-waitlist-core.js`
- `functions/core/unify-waitlists-core.js`
- `src/pure/pedido-split.js`

Proyectos de memoria citados:
- `project_backorder_split_line_bug.md`
- `project_lista_espera_no_compromete.md`
- `project_order_number_counter.md`
- `project_bo_migration_100_app.md`
- `project_feat_unificar_lineas_asig_2026-10-20.md`
- `project_fix_stock_cardcode_h1_2026-10-20.md`
