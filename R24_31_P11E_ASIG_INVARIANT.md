# R24 P11.E (D5) — asig-invariant legacy → health-check worker moderno

Decisión D5 del Frente P11. Migrar la verificación de invariantes sobre
`stock_asignado` del legacy (`functions/core/asig-invariant.js`) al stack
moderno (`modern/`), con PG constraints donde corresponda y un worker
scheduled que loguee violaciones sin tocar datos reales.

---

## 1. Contrato legacy — qué detectaba realmente

`functions/core/asig-invariant.js` (v1520, 2026-10-29) expone **una sola**
función: `findZombieAsigLines(lines)`. Devuelve los índices de las líneas con
`state === 'ASIG'` y `qtyOpen <= 0`.

Consumidores (grep global):

- `functions/core/reparto-core.js`:
  - `applyRepartoManualCore`: dentro de la transacción, antes de `tx.update`,
    rechaza si la línea tocada o las apendeadas quedarían ASIG con
    `qtyOpen<=0`. Zombies previas en otras líneas no bloquean.
  - `revertSobreAsignadas`: antes de escribir cada pedido, si el resultado
    tendría una zombie **nueva**, no se escribe y va a `errors[]`.
- `tests/functions/asig-invariante-qtyopen.test.js`: 6 tests que cubren el
  invariante.

Es decir: el legacy sólo cubría **zombie ASIG** inline (bloqueo pre-write),
no un health-check de catálogo entero. La tarea R24 P11.E lo amplía: en
moderno queremos todos los invariantes que la lista enumera, pero bajo dos
modos distintos según naturaleza:

1. **Constraints PG** — invariantes que se pueden bloquear a nivel storage.
2. **Worker scheduled + log** — invariantes derivados / cross-tabla / de
   consistencia histórica, que un constraint no cubre sin añadir acoples
   indeseados.

### 1.1 Invariantes de la lista original (tarea) mapeados

| # | Invariante tarea                                          | Decisión moderna |
|---|-----------------------------------------------------------|------------------|
| 1 | ASIG con `sku` que no existe en `productos`               | Worker (rule `sku_not_found`) |
| 2 | ASIG con `cardCode` que no existe en `clientes`           | Worker (rule `client_not_found`) |
| 3 | ASIG con `pedidoId` inválido o huérfano                   | FK + Worker (rule `orphan_pedido`) |
| 4 | ASIG huérfana (sin pedido activo)                         | Worker (ver `cancelled_pedido`) |
| 5 | `qty_asignada < qty_entregada`                            | **Constraint PG** (ya existe) |
| 6 | `qty_asignada > qty_total_pedido_linea`                   | Worker (rule `qty_mismatch`) |
| 7 | SKU facturado que reaparece como ASIG abierta             | Worker (rule `invoiced_pedido`) |
| 8 | Doble actualización (2 ASIG activas en la misma línea)    | **Constraint PG** (unique partial, ya existe) |
| 9 | Cancelaciones no reflejadas (ASIG activa pero pedido cancelled) | Worker (rule `cancelled_pedido`) |
| 10 | Liberación inconsistente (ASIG cancelada pero stock_snapshot no refleja) | Fuera de scope R24 P11.E (vive en stock-snapshots worker; depende del reparto dep12) |
| 11 | Eventos repetidos (mismo `claim_token` procesado 2 veces) | Fuera de scope (lo cubre `sap_outbox` R24 P1.B — unique `(target_uid, idempotency_key)`) |

Ampliación ortogonal: se agrega `zombie_asig` (equivalente moderno de
`findZombieAsigLines`) + `deposito_inconsistent` (reservada para post-D11
cuando reparto dep12 esté en PG; no activa hoy).

---

## 2. Invariantes ya reforzados por constraints PG (no requieren worker)

Revisé `modern/packages/db/migrations/011_stock_asignado.sql` y `010_pedido_lineas_r14.sql`:

- `CHECK (qty_asignada > 0)` — sí, ya existe.
- `CHECK (qty_entregada >= 0)` — sí.
- `CHECK (qty_entregada <= qty_asignada)` (`chk_stock_asignado_qty_balance`) — sí.
- `UNIQUE (pedido_linea_id) WHERE released_at IS NULL` (`uq_stock_asignado_linea_active`) — sí.
- `FOREIGN KEY (pedido_id) REFERENCES pedidos(id) ON DELETE CASCADE` — sí.
- `FOREIGN KEY (pedido_linea_id) REFERENCES pedido_lineas(id) ON DELETE CASCADE` — sí.
- `CHECK (qty_open + qty_invoiced + qty_cancelled + qty_recycled <= cantidad)` en `pedido_lineas` — sí.

**Conclusión**: la migración 041 no necesita agregar CHECK constraints
adicionales sobre `stock_asignado`. Toda la paridad semántica con el legacy
queda cubierta por constraints existentes **+** el worker.

---

## 3. Migración 041 — `asig_invariant_log`

Archivo: `modern/packages/db/migrations/041_asig_invariant_log.sql`.

```sql
CREATE TABLE IF NOT EXISTS asig_invariant_log (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  detected_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  rule_id       TEXT NOT NULL,
  asig_id       UUID REFERENCES stock_asignado(id) ON DELETE CASCADE,
  details       JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolved_at   TIMESTAMPTZ NULL,
  resolved_by   TEXT NULL,
  resolved_note TEXT NULL
);

CREATE UNIQUE INDEX uq_asig_invariant_log_open
  ON asig_invariant_log(asig_id, rule_id)
  WHERE resolved_at IS NULL;
```

Dos índices secundarios para el dashboard (`rule_id + detected_at`,
`detected_at`). La idempotencia la garantiza el `UNIQUE partial` sobre
`(asig_id, rule_id) WHERE resolved_at IS NULL`: si un invariante ya está
reportado y abierto, un segundo tick con `ON CONFLICT DO NOTHING` es no-op.

Agregado también `AsigInvariantLogTable` en
`modern/packages/db/src/schema-r14.ts` y mapeado como `asig_invariant_log` en
`DatabaseR14`, así Kysely tipea correctamente el repo del worker.

---

## 4. Worker — `asig-invariant-worker.ts`

Archivo: `modern/apps/api/src/workers/asig-invariant-worker.ts`.

Patrón seguido (idéntico al resto de workers del stack):

- Factory `createAsigInvariantWorker({ db })`. Si `db` es `undefined`, modo
  fixture en memoria (necesario para los tests unit sin PG real; coherente
  con `bo-asig-fifo-worker`, `waitlist-ttl-worker`, `notifications`).
- Un único método público: `tick()`. Retorna
  `{ checked, findings, loggedNew, loggedSkippedDupe, errors }`.
- **No modifica datos reales**. No hay `UPDATE` / `DELETE` sobre
  `stock_asignado`, `pedidos`, `pedido_lineas`, `productos`, `clientes`. Solo
  lectura masiva + `INSERT ... ON CONFLICT DO NOTHING` sobre
  `asig_invariant_log`.
- Idempotencia:
  - En PG, el unique partial de la migración 041.
  - En fixture, un `Set<string>` con `${asig_id}:${rule_id}` que simula el
    mismo comportamiento para los tests.

### 4.1 Reglas detectadas

```
sku_not_found, client_not_found, orphan_pedido, cancelled_pedido,
invoiced_pedido, zombie_asig, qty_mismatch, deposito_inconsistent
```

`deposito_inconsistent` queda reservada; su implementación concreta depende
de que `pedido_lineas` guarde `deposito` (hoy vive en header del pedido o se
infiere por BD legacy). No se chequea en el loop actual.

### 4.2 Scheduling propuesto

**05:00 ART (08:00 UTC)**, diario. Razón:

- Fuera de horario comercial (menor contención sobre `stock_asignado`).
- Después de los TTL workers (`waitlist-ttl`, `sap-outbox`, `auto-confirm`)
  que corren alrededor de 03:00-04:00 UTC. Con esto el health-check ve el
  estado post-TTL (si un TTL moviera estado, el worker lo vería sin ruido
  concurrente).
- No colisiona con el F8 nightly snapshot (02:00 UTC).

La wiring del cron (Cloud Scheduler → endpoint HTTP, o Cloud Run Job
scheduled) se deja fuera del PR: cuando este frente llegue a staging, se
agregará en infra/ junto con los demás workers. El worker está diseñado
como función pura `tick()` llamable por cualquier runtime.

---

## 5. Tests

Archivo: `modern/apps/api/__tests__/behavior/asig-invariant-worker.behavior.test.ts`.

Siguiendo el patrón `behavior/*.behavior.test.ts`:

- **Fixture mode (default)** — 11 tests que cubren las 7 reglas activas +
  idempotencia (I1), filtro de released (I2) y happy path (H1, H2). Un seed
  sintético por test, con casos deliberadamente inconsistentes (SKU borrado,
  cliente borrado, qty inconsistente, pedido cancelado, línea facturada,
  zombie). Verifican que el worker los detecta y loggea y que un segundo
  `tick()` consecutivo no duplica reportes.
- **PG mode** — 2 tests `describe.skip` por defecto, activables con
  `REQUIRE_PG=1`. Arrancan embedded-postgres, aplican las 41 migraciones,
  validan que (a) el CHECK `qty_asignada > 0` rechaza qty=0 (defensivo
  — lo mismo que el legacy hacía con validación en caliente) y (b) el
  unique partial del log se comporta como se espera.

Resultado local:

```
Test Files  1 passed (1)
     Tests  11 passed | 2 skipped (13)
```

Correr también `bo-asig-fifo` y `notifications-worker` para descartar
colateral: 28 passed total.

El typecheck de `@shimano/api` queda limpio (`tsc --noEmit` sin errores).

### Seguimiento CI de la PR original

El primer CI de #1658 falló por dos variables `let` (`pgUser`, `pgPass`) que no se reasignaban en el test PG; no era un fallo del worker ni de la migración. Vercel también quedó bloqueado por un rate limit externo. En la rama aislada de REC-02 se corrigieron únicamente esas declaraciones a `const`; el warning preexistente de `reparto.repository.ts` no bloquea el lint.

Validación REC-02 en la rama nueva desde `origin/main` actualizado: `pnpm -r lint` sin errores (solo warnings preexistentes), typecheck/build de shared, db y api OK, test focalizado fixture `11 passed / 2 skipped`, test focalizado con `REQUIRE_PG=1` `13 passed`, y suite completa de API `78 archivos pasaron, 927 tests pasaron, 18 skips` después de construir los paquetes workspace.

---

## 6. Qué no hace este worker (explícito)

- **No elimina** registros huérfanos. Nunca.
- **No cierra** ASIG cancelled/invoiced automáticamente. Eso es decisión
  humana (abrir ticket en UI, remediar manualmente, setear
  `asig_invariant_log.resolved_at`).
- **No reconcilia** `stock_snapshots`. Ese flujo vive en `revertSobreAsignadas`
  legacy / futuro worker dep12 y está fuera del scope R24 P11.E.
- **No emite notificaciones** por sí mismo. La integración con
  `notifications` queda para un frente posterior (E2E con dashboards).

---

## 7. Diff resumen

```
modern/packages/db/migrations/041_asig_invariant_log.sql    (new)
modern/packages/db/src/schema-r14.ts                        (+ AsigInvariantLogTable)
modern/apps/api/src/workers/asig-invariant-worker.ts         (new)
modern/apps/api/__tests__/behavior/
  asig-invariant-worker.behavior.test.ts                     (new)
R24_31_P11E_ASIG_INVARIANT.md                                (new — este reporte)
```

Legacy intacto: `functions/core/asig-invariant.js` y sus consumidores
(`reparto-core.js`) no se tocan en este PR. La migración legacy→moderno es
aditiva; el corte de tráfico vive en la fase siguiente del plan R24.

---

## 8. Commits planeados

1. `R24 P11.E: migración 041 asig_invariant_log + schema R14 type`
2. `R24 P11.E: health-check worker asig-invariant (fixture + PG mode)`
3. `R24 P11.E: tests behavior + reporte R24_31_P11E`

PR: "R24 P11.E: migrar asig-invariant + health-check worker".
**No mergear** (directiva del enunciado).
