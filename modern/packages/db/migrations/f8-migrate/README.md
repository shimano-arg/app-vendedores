# F8 migrate — Firestore -> PostgreSQL 16

R17 §10 implementación real. **Dry-run por default. NO ejecutar contra
producción sin autorización explícita (ticket + backup).**

## Objetivo

Migrar collections Firestore enumeradas en `F8_MIGRACION_DATOS_DISENO.md`
§3 + Bloque C R15 §9 a las tablas Postgres 16 del paquete `@shimano/db`:

Bloque A (ya operativo):

- `product_catalog` -> `productos`
- `client_master` + `sap_clients` -> `clientes`
- `cartera_vendor` + `roles` -> `vendedores`
- `pedidos` -> `pedidos` + `pedido_lineas`
- `stock_daily_snapshots` -> `stock_snapshots`

Bloque C (R17 §10, nuevo):

- `client_buyer_stats` -> 4 tablas (`client_buyer_stats`,
  `..._window`, `..._top_sku`, `..._top_categoria`)
- `forecast_output` + `forecast_output_meta` -> `forecast_run` +
  `forecast_subfamilia_output` + `forecast_point`
- `forecast_config` -> `forecast_config`
- `targets` -> `targets`
- `vdi_target_altas` -> `target_altas`
- `visits` (+ `photos[]` embed) -> `visits` + `visit_photos`
- `tasks` -> `tasks`
- `notifications` -> `notifications`

No toca BigQuery, no toca el pipeline del agente WhatsApp, no escribe
a Firestore.

## Modos

```
f8-migrate --source=fixtures --dry-run                  # default; local, seguro
f8-migrate --source=fixtures --commit --pg-url=...      # PG local, REAL writes
f8-migrate --source=firestore --project=<staging> ...   # Firestore + flags autoriz.
f8-migrate --resume-run=<uuid> --commit                  # reanuda run previo
f8-migrate --rollback-run=<uuid> --commit                # borra run por f8_run_id
```

Parámetros clave:

- `--commit`: habilita writes a PG (sin este, dry-run).
- `--pg-url=postgres://...`: connection string (fallback: env POSTGRES_*).
- `--only=vendedores,clientes,...`: limita colecciones.
- `--resume-run=<uuid>`: skip colecciones con log `ok` en `migration_log`.
- `--rollback-run=<uuid>`: DELETE WHERE `f8_run_id`.
- `--yes-i-am-sure --authorized-by=<ticket>`: requerido en prod.

## Guarantees R17 §10

- **UPSERT idempotente** con `ON CONFLICT DO UPDATE` + predicate
  parcial donde el índice unique es parcial.
- **No descartar silenciosamente**: todo registro rechazado (zod,
  FK, dedup) va a `migration_quarantine` con `reason_code` categorizado.
- **Advisory lock** por `run_id` previene concurrencia.
- **Trigger** `f8_reject_old_source_updates` rechaza UPDATE si
  `new.source_updated_at < old.source_updated_at`.
- **Rollback** por `f8_run_id` recorre tablas hojas → padres.
- **Resume** por `migration_log`.
- **Reconciliación** post-run: `reconcileCounts()` imprime COUNT(*) por
  tabla `WHERE f8_run_id=<run>`.

## Fixtures

Carpeta `fixtures/` contiene datos sintéticos (`CARD-xxxx`, `VEND-SIM-xx`,
etc). **NO usar datos reales** (CLAUDE.md §Seguridad y privacidad).

Cada fixture incluye al menos 1 dup y/o 1 orphan para probar quarantine.

## Observabilidad

Cada run escribe a `migration_log` (ver `030_f8_quarantine.sql`): count,
checksum, duration, severity por collection. En commit mode se usa el
`createPgLogger`; en dry-run solo stdout JSON.

## Tests

```
pnpm --filter @shimano/db-f8-migrate test
```

51 tests: 42 unit (sin PG) + 9 integration (contra EmbeddedPostgres
local, puerto aleatorio, datadir temporal).

Mapa F.1-F.10 → tests: ver `docs/archive/r17-r24/R17_F8_RECONCILIACION_REPORT.md`.

## Estado

**OPERATIVO contra fixtures + PG local**.

Pendiente para habilitar prod (fuera de R17 §10):

- Admin SDK Firestore binding (agregar `firebase-admin` dep).
- WIF / service account (ver ADR-0019).
- Integración CI con contenedor PG.
- Runbook A08 (operacional, fuera del repo).

**NO MIGRAR DATOS PRODUCTIVOS sin autorización explícita.**
