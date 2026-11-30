# ADR-0003: PostgreSQL 16 como datastore primario

- **Estado**: Aceptada (estado objetivo; migracion por fases)
- **Fecha**: 2026-11-30
- **Decisores**: owner
- **Vinculo**: Resolucion Consolidada N 3 Section 4.1
- **Relacionado**: ADR-0006 (reemplazo realtime)

## Contexto

Firestore actual sostiene ~15 colecciones criticas: `vendedores`, `clientes`,
`pedidos`, `pedido_lineas` (subcol), `stock_snapshots`, `counters`, etc.
Problemas observados (ver `project_backorder_split_line_bug.md`,
`project_audit_bo_asig_v1126_v1127.md`, `project_order_number_counter.md`):

1. **Sin integridad referencial**: pedidos con `clienteId` apuntando a clientes
   borrados; `vendedorId` sin FK.
2. **Transacciones limitadas**: `runTransaction` Firestore funciona pero no
   permite joins; auditoria BO/ASIG requirio 822 LOC de dedupe server-side.
3. **Agregaciones costosas**: contar `pedidos where state='confirmed'` tiene
   que paginar manualmente.
4. **Costo de reads**: cada `onSnapshot` consume 1 read por doc por update; con
   ~500 pedidos activos y 10 vendedores conectados = ~5000 reads/min.
5. **Reportes mixtos**: hoy BQ copia datos desde Firestore via Stream BQ
   extension (que ya se rompio dos veces; ver
   `feedback_firebase_deploy_extensions_force.md`).

## Opciones consideradas

| DB | Integridad | Costo | Realtime | BQ bridge | Operabilidad |
|----|-----------|-------|----------|-----------|--------------|
| **PostgreSQL 16 (Cloud SQL)** | FK + CHECK + triggers | medio | `LISTEN/NOTIFY` + SSE | Datastream / Dataflow | bien conocido |
| Firestore (actual) | ninguna | alto a escala | nativo | Stream BQ extension | sin DBA |
| MongoDB Atlas | ninguna | medio-alto | change streams | Atlas Data Federation | distinto paradigma |
| CockroachDB | FK | alto | CDC | si | overkill para <100 req/s |
| Supabase (Postgres hosted) | FK | bajo a medio | realtime nativo | via replica | opcion para MVP |

## Decision

Adoptamos **PostgreSQL 16** en Cloud SQL (southamerica-east1) con replica
regional en prod, accedido via **Kysely** (query builder tipado) + driver `pg`.
Desde el scaffold: `@shimano/db` encapsula schema + cliente.

## Justificacion

- FK + CHECK + triggers resuelven de raiz las clases de bugs que hoy requieren
  Cloud Functions de reconciliacion (ver `project_prevenir_sobreasig_y_waitlists_huerfanas.md`).
- `NUMERIC(14,2)` elimina los errores de float en precios.
- `LISTEN/NOTIFY` + SSE (ADR-0006) reemplaza Firestore `onSnapshot` con costo
  fijo, no por read.
- Cloud SQL tiene backups PITR, IAM auth, SSL enforced; es la opcion mas
  predecible operativamente para una app regulada por el group corporate.
- Kysely elige tipos desde las interfaces TS que escribimos nosotros (no
  genera migraciones): da control sin schema-drift silencioso.

## Consecuencias

### Positivas
- Integridad por diseno; menos codigo de "guard" en Cloud Functions.
- Queries complejas (joins, agregaciones) nativas.
- Backups automatizados.

### Negativas
- Hay que escribir migrations (vs Firestore schemaless).
- Scaling vertical mas limitado (Firestore escala horizontal automatico).
- Firestore no se puede apagar del dia a la noche: migracion por fases obliga
  a mantener dual-write por semanas (riesgo de deriva).
- Requiere Cloud SQL Proxy o VPC connector desde Cloud Run (~1min setup extra).

## Mitigaciones

- Dual-write controlado por feature flag por entidad (`clientes`, luego
  `pedidos`, luego `stock`).
- Script de reconciliacion `diff_firestore_vs_pg.py` corriendo cada hora.
- Alertas en Sentry (ya configurado, ver `reference_sentry_mcp.md`) si delta > 0.

## Plan de migracion de datos (resumen)

1. **Semana 0**: scaffold local corriendo, tests verdes. (este PR)
2. **Semana 1-2**: Terraform apply en `dev`. Backfill `vendedores` desde export.
3. **Semana 3-4**: dual-write `clientes` (write a FS + PG, read de FS). Validacion.
4. **Semana 5-6**: cutover `clientes`: read de PG. Mantener FS espejo.
5. **Semana 7-10**: idem `pedidos` + `pedido_lineas`. Migracion de counters
   usando SEQUENCE Postgres.
6. **Semana 11-12**: cutover `stock_snapshots`. Deprecar Firestore (read-only).
7. **Semana 13+**: eliminar Firestore una vez auditado 30 dias sin fallbacks.
