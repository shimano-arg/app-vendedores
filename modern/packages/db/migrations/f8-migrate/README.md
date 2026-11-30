# F8 migrate — Firestore -> PostgreSQL 16 (prototipo)

Prototipo R14 §12. **Dry-run por default. NO ejecutar contra producción sin autorización explícita (Mariano + ticket + backup).**

## Objetivo

Migrar collections Firestore enumeradas en `F8_MIGRACION_DATOS_DISENO.md` §3 a las tablas Postgres 16 del paquete `@shimano/db`:

- `product_catalog` -> `productos`
- `client_master` + `sap_clients` -> `clientes`
- `cartera_vendor` + `roles` -> `vendedores`
- `pedidos` -> `pedidos` + `pedido_lineas`
- `stock_daily_snapshots` -> `stock_snapshots`

No toca BigQuery, no toca el pipeline del agente WhatsApp, no escribe a Firestore.

## Modos

```
f8-migrate --source=fixtures --dry-run     (default; local, seguro)
f8-migrate --source=fixtures --commit      (PG local)
f8-migrate --source=firestore --project=<staging> --dry-run
f8-migrate --source=firestore --project=<staging> --commit
f8-migrate --source=firestore --project=<prod> --commit --yes-i-am-sure --authorized-by=<ticket>
```

## Fixtures

Carpeta `fixtures/` contiene datos sintéticos. **NO usar datos reales** (CLAUDE.md §Seguridad y privacidad).

## Observable

Cada run inserta en `migration_log` (ver `004_f8_legacy_ids.sql`): count, checksum, duración, severity por collection.

## Estado

**PROTOTIPO**. No ejecutable contra prod. Pendiente:
- Admin SDK lector real.
- Autenticación con Workload Identity Federation (ver ADR-0019).
- Tests E2E contra PG dockerizado.
- Integración CI.
