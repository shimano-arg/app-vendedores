# R22 Frente B — F8 rediseño checksum POST-write + atomic restore + quarantine

## Contexto

R21 (migración 037) introdujo `row_checksum` = SHA-256 del estado PRE-write.
El rollback lo comparaba contra el estado actual. **Crítica R22 §6**: después
del UPSERT la fila ya no está en el estado PRE-write — el checksum PRE
nunca matchea el actual y una mod legítima de F8 se confunde con cambio comercial.

## Diseño R22

Tres columnas nuevas en `migration_before_images` (migración 038):

| Columna               | Semántica                                                                           |
|-----------------------|-------------------------------------------------------------------------------------|
| `pre_write_row_json`  | **A** — estado completo PRE-write (JSONB). Usado para RESTAURAR durante rollback.   |
| `post_write_checksum` | **B** — sha256(canonical(row)) del estado POST-write. Usado para VERIFICAR.         |
| `operation_sequence`  | Orden intra-run monotónico. Último post_checksum es el vigente en multi-UPSERTs.    |

Compara durante rollback (dentro de `BEGIN ... COMMIT SERIALIZABLE`):

- `SELECT * FROM tbl WHERE pk ...` → `current_row`
- `current_checksum = sha256(canonical(current_row))`
- Si `current_checksum == post_write_checksum` → fila intacta como F8 la dejó
  → restaurar `pre_write_row_json` (o DELETE si operation=insert).
- Si `current_checksum != post_write_checksum` → modificación comercial
  posterior → **QUARANTINE** (NO sobrescribir).
- Para `operation='delete'` F8: si `current_row == NULL` → re-INSERT A; si
  existe → QUARANTINE (alguien re-insertó, no sobrescribir).

Writer R22: `captureBeforeImagesAppendOnly` (SELECT pre + INSERT backup, post=NULL)
→ caller UPSERT real → `finalizePostWriteChecksum` (SELECT post + UPDATE backup).
Misma txn → TOCTOU-safe. ON CONFLICT DO NOTHING preserva primer A; UPDATE separado
rellena último B.

## Eliminación fallback timestamp

R20 §10 usaba `updated_at > captured_at + toleranceMs`. R22 lo desactiva
para `mode='production'` (default del wrapper R22). Si `post_write_checksum`
está NULL para una operación que lo requeriría, se lanza
`PostWriteChecksumMissingError`. El wrapper legacy `rollbackByRunId` setea
`mode='test'` por back-compat con suites que insertan before-images sin
pasar por el writer; `F8_ROLLBACK_MODE=production` lo fuerza.

El workflow `f8-e2e-emulator.yml` falla cerrado si `F8_ALLOW_TIMESTAMP_FALLBACK`
está seteado.

## Tabla de 8 casos

| # | Caso                                           | Archivo test                              | PG real | Estado |
|---|------------------------------------------------|-------------------------------------------|---------|--------|
| 1 | UPDATE intra-tolerancia <2s                    | pg-rollback-checksum-v2.test.ts  C1       | sí      | PASS   |
| 2 | INSERT F8 + mod comercial post-insert          | pg-rollback-checksum-v2.test.ts  C2       | sí      | PASS   |
| 3 | DELETE F8 + re-insert comercial mismo PK       | pg-rollback-checksum-v2.test.ts  C3       | sí      | PASS   |
| 4 | Tabla sin `updated_at` → checksum POST detecta | pg-rollback-checksum-v2.test.ts  C4       | sí      | PASS   |
| 5 | Múltiples UPSERT intra-run                     | pg-rollback-checksum-v2.test.ts  C5       | sí      | PASS   |
| 6 | Rollback concurrente 2 workers                 | pg-rollback-checksum-v2.test.ts  C6       | sí      | PASS   |
| 7 | TOCTOU — SERIALIZABLE                          | pg-rollback-checksum-v2.test.ts  C7       | sí      | PASS   |
| 8 | mode=production + post_checksum NULL → throw   | pg-rollback-checksum-v2.test.ts  C8       | sí      | PASS   |

Más E2E emulator R22: `pg-end-to-end-emulator-r22.test.ts` seed 100 clientes,
10 UPDATE + 5 DELETE + 5 INSERT comerciales, rollback mode=production,
verificación de 85 filas F8 revertidas + 10 preservadas + 5 app-inserts intactas.

## Artefactos

- `modern/packages/db/migrations/038_f8_before_images_post_write_checksum.sql`
- `modern/packages/db/migrations/f8-migrate/src/f8/before-images-writer.ts`
  (reescrito: capture/finalize/delete; exportes checksum).
- `modern/packages/db/migrations/f8-migrate/src/f8/rollback-safe.ts`
  (checksum POST + elimina fallback timestamp PROD; `PostWriteChecksumMissingError`).
- `modern/packages/db/migrations/f8-migrate/src/pg-writer.ts`
  (20 upserts con `maybeFinalizePostWriteChecksum`; wrapper legacy `mode='test'`).
- `modern/packages/db/migrations/f8-migrate/__tests__/pg-rollback-checksum-v2.test.ts`
  (8 casos R22 §6).
- `modern/packages/db/migrations/f8-migrate/__tests__/pg-end-to-end-emulator-r22.test.ts`
  (E2E 100 docs).
- `.github/workflows/f8-e2e-emulator.yml` (+ `F8_ALLOW_TIMESTAMP_FALLBACK`
  prohibido; + steps R22 con `REQUIRE_PG=1`).

## Verificación

PG real embebido (16.16, Windows x64): `pnpm --filter @shimano/db-f8-migrate test`
corre 18 test files / **103 tests PASS** incluyendo los nuevos R22 y la suite
legacy R18/R19/R20 (back-compat vía `mode='test'` en wrapper).

Typecheck + build OK.

## Restricciones respetadas

- Sin `gh pr merge --admin`.
- Sin `SKIP_PREPUSH`.
- Sin force-push.
- Sin F8 contra Firestore prod (tests PG + fixtures sintéticos; no secretos).
- Sin migración de datos productivos.
- Fallback timestamp eliminado del path PROD (operaciones certificadas).
