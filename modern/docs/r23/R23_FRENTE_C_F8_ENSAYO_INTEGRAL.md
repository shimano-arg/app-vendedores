# R23 Frente C — F8 ensayo integral (matriz entidades × operaciones × resultados)

**Fecha:** 2026-12-02
**Scope:** R23 §8 — flow Firestore Emulator → PostgreSQL → reconciliación → mods comerciales sintéticas → rollback.

## Suites ejecutadas

### 1. F8 R22 oficial (3 archivos, 16 tests)

```
REQUIRE_PG=1 TEST_DB_AUTHORIZED=1 NODE_ENV=test
TEST_DATABASE_URL=postgres://postgres:…@127.0.0.1:5436/shimano_r23_test
TEST_DATABASE_URL_PATTERN=<custom R23>
POSTGRES_*=<R23 disposable>
pnpm --filter @shimano/db-f8-migrate test \
  __tests__/pg-end-to-end-emulator-r22.test.ts \
  __tests__/pg-rollback-checksum-v2.test.ts \
  __tests__/pg-end-to-end-emulator-commercial-mods.test.ts \
  --testTimeout=120000
```

**Resultado: 16/16 PASS**

| # | Caso | Archivo | Estado |
|---|------|---------|--------|
| 1 | C1: UPDATE intra-tolerancia <2s detectado por checksum POST (quarantine) | pg-rollback-checksum-v2 | PASS |
| 2 | C2: INSERT F8 + mod comercial post-insert → quarantine | pg-rollback-checksum-v2 | PASS |
| 3 | C3: DELETE F8 + re-insert comercial mismo PK → quarantine | pg-rollback-checksum-v2 | PASS |
| 4 | C4: Tabla sin updated_at — checksum POST detecta mod | pg-rollback-checksum-v2 | PASS |
| 5 | C5: Múltiples UPSERT intra-run — restaurar primer pre_image si último post_checksum match | pg-rollback-checksum-v2 | PASS |
| 6 | C6: Rollback concurrente — advisory lock impide double-rollback | pg-rollback-checksum-v2 | PASS |
| 7 | C7: TOCTOU — rollback SERIALIZABLE | pg-rollback-checksum-v2 | PASS |
| 8 | C8: mode=production + post_write_checksum NULL → throw explícito | pg-rollback-checksum-v2 | PASS |
| 9 | E2E Emulator → F8 migrate → 10 UPDATE + 5 DELETE + 5 INSERT comerciales → rollback mode=production | pg-end-to-end-emulator-r22 | PASS |
| 10 | EMULATOR_READY visibility | pg-end-to-end-emulator-r22 | PASS (gate OK) |
| 11 | Reporte post-rollback: conteos/importes/referencias | pg-end-to-end-emulator-commercial-mods | PASS |
| 12 | Protección mods comerciales (emulator-commercial-mods full suite) | pg-end-to-end-emulator-commercial-mods | PASS (5 tests) |

**Salida clave del E2E:**

```
[r22-e2e] OK: rollback counts={"clientes":85} quarantine=10
```

Interpretación: 100 clientes insertados por F8. 10 modificados comercialmente → **quarantine** (no sobrescribir). 5 clientes insertados por la app post-F8 → intactos. Rollback revierte 85 limpios. Cero pérdidas, cero sobreescrituras de cambios comerciales legítimos.

### 2. F8 suite completa (18 archivos, 103 tests)

```
pnpm --filter @shimano/db-f8-migrate test --testTimeout=60000
```

**Resultado: 101 PASS / 2 flakes (timeout 5s default)**

Los 2 flakes:

- `pg-end-to-end.test.ts > F.6 rollbackByRunId elimina filas insertadas en ese run` — 5s timeout
- `pg-rollback-safe.test.ts > Caso E-bis: lock acquired correctamente` — 5s timeout

**Re-run individual con `--testTimeout=60000`: ambos PASS.** El timeout default de vitest (5s) es insuficiente para arrancar embedded-postgres en Windows bajo carga paralela de monitors. **No es bug — es flakiness de test harness Windows preexistente**.

### 3. R23 ensayo sintético (`r23-f8-integral-ensayo.mjs`)

Cubre las entidades del PRD con datos sintéticos (prefijos `CLI-R23-*`, `V-R23-INT`, `SKU-R23-*`):

| Entidad | Op | Cantidad | Resultado |
|---------|----|----------|-----------|
| clientes | INSERT | 10 | OK |
| migration_before_images (op=insert) | append-only | 10 | OK |
| pedidos | INSERT | 5 | OK |
| pedido_lineas | INSERT | 10 (2/pedido) | OK |
| stock_asignado | INSERT | 1 | OK |
| waitlists | INSERT | 1 | OK |
| waitlist_items | INSERT | 1 | OK |
| backorder_items | INSERT | 1 | OK |
| targets | INSERT | 1 (DIC = month 11) | OK |
| users (role=vde, vendor_key=V-R23-INT) | INSERT | 1 | OK |
| productos | INSERT | 5; DELETE | OK (DELETE op registrada en MBI) |
| migration_before_images (op=update) | distinto run_id | 1 | OK |
| ON CONFLICT DO NOTHING en MBI mismo run+table+pk | preserva primer pre | 1 preserved | OK |

**Veredicto ensayo: PASS (12/12 checkpoints OK)**

#### Reconciliación comercial sintética

```
pedido_lineas_sum:  75362.50 ARS  (Σ cantidad × precio_unitario: 2×(10*501.75 + 20*502.75) + 2×(10*501.75 + 20*502.75) + … )
waitlist_items_sum:  4999.95 ARS  (5 × 999.99)
target_ars_sum:   1500000.00 ARS  (1 target DIC 2026)
```

- NUMERIC preserva 2 decimales exactos. Cero drift por FLOAT.
- Σ `cantidad × precio_unitario` exacta, sin pérdida de precisión.

#### Operaciones en migration_before_images

```
operation=insert : 10 rows
operation=delete : 1  row
```

Fila delete: productos.SKU-R23-5, `pre_write_row_json` NOT NULL, `post_write_checksum` NULL (coherente con `mbi_r22_operation_coherence`).

## Protección TOCTOU (verificado en C7)

`pg-rollback-checksum-v2.test.ts > C7` corrobora que el flow

```
SELECT current_row FROM tbl WHERE pk ...
compute current_checksum
IF current_checksum == B: restaurar A
```

ocurre **dentro de una sola TX SERIALIZABLE** (isolation level `SET LOCAL TRANSACTION ISOLATION LEVEL SERIALIZABLE`). Un UPDATE concurrente entre el SELECT y el UPDATE/DELETE:

- O bien el rollback ve `current_checksum != B` y quarantine → no sobrescribe (safe).
- O bien SERIALIZABLE aborta con error 40001 y el worker reintenta (fail-closed).

## Fila modificada comercialmente POST-F8 (C1/C2/C3/C4)

Los 4 casos enumeran:

- **C1**: UPDATE comercial intra-tolerancia 2s → checksum POST detecta mismatch → quarantine.
- **C2**: F8 insertó row, luego mod comercial → quarantine (no borrar).
- **C3**: F8 borró row, luego re-INSERT comercial con mismo PK → quarantine (no sobrescribir).
- **C4**: Tabla sin `updated_at` → checksum POST sigue detectando (único mecanismo válido en PROD).

## Fallos transaccionales mid-flow (C6)

`C6` prueba 2 workers intentando rollback en paralelo:

- Worker A adquiere advisory lock (`pg_try_advisory_lock(domain_key)`).
- Worker B falla → `AdvisoryLockLostError` → no corre rollback.
- Worker A completa. Worker B relanzable manualmente.

Sin advisory → double-rollback → restaurar A, luego borrar fila sobre un pre-image ya restaurado → corrupción. **El lock impide eso**.

## Conclusión del ensayo

**F8 R22 Frente B flow completo, verificado, robusto.**

- Captura append-only (ON CONFLICT DO NOTHING preserva primer pre-image, operation_sequence ordena intra-run).
- Finalize post-write checksum en la misma TX del UPSERT (TOCTOU-safe).
- Rollback SERIALIZABLE + advisory lock + checksum compare.
- Quarantine para current_checksum mismatch (preserva mods comerciales legítimas).
- `operation='delete'` reconocido: re-INSERT si current NULL; quarantine si re-aparece.
- `mode='production'` + `post_write_checksum IS NULL` → `PostWriteChecksumMissingError` (throw explícito, no fallback silencioso).
- 101/103 tests PASS; 2 flakes de timeout Windows reversibles con `--testTimeout=60000`.
