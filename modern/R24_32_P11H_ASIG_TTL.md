# R24 P11.H — TTL de Stock Asignado

## Estado

PR borrador pendiente de revisión. El cambio está en la rama aislada
`fix/rec-03-asig-ttl`, basada en `origin/main` actualizado (`208fb2a7`). No
se hizo merge, deploy ni escritura en SAP, Firestore, BigQuery o PostgreSQL
productivo.

## Recuperación y causa

Se recuperaron cuatro commits que habían quedado en la worktree bloqueada de
Claude (`r24/p11h-asig-ttl`): migración, regla 7/60 días, worker y consulta de
reservas activas. La worktree original no se modificó.

Durante la revisión se encontraron tres riesgos que impedían cerrar P11.H:

1. El `release()` moderno sólo escribía `released_at`; la fila podía seguir
   apareciendo como `state='activo'` y ser candidata al TTL de 60 días.
2. El worker intentaba poner `qty_asignada=0`, pero el esquema conserva la
   invariante `qty_entregada <= qty_asignada`; una asignación parcialmente
   entregada podía fallar o perder su historial.
3. Un error al liberar el snapshot se registraba y se continuaba, dejando
   estado expirado y stock reservado desalineados. Ahora la transacción revierte
   y el siguiente tick reintenta.

También había dos entradas `asig-ttl-sweep` en el YAML, y una usaba
`olderDays` mientras el worker recibe `ttlDays`. Se dejó una sola entrada,
03:00 ART, con el payload correcto.

## Cambios

- `stock_asignado` agrega `state`, `expired_at`, índice de scan y
  `asig_ttl_log`, sin borrar filas.
- Soft TTL de 7 días: sólo ASIG activas recientes bloquean stock físico;
  las anteriores siguen visibles como historial/demanda pero no se incluyen
  en la lista de reservas que bloquean.
- Hard TTL de 60 días: el worker toma la fila con `FOR UPDATE`, revalida,
  libera sólo `qty_asignada - qty_entregada`, marca `state='expired'` y
  registra auditoría idempotente.
- La cantidad asignada y entregada se conserva; `state` determina si la fila
  sigue reservando.
- Liberación manual y liberación por vencimiento de waitlist marcan
  `state='released'` y conservan el motivo.
- Se agregó `POST /internal/asig-ttl/run`. Sin PostgreSQL verificable responde
  `503 asig_ttl_requires_pg` y no corre sobre fixtures.
- El cron continúa documentado, pero no se activa en infraestructura ni en
  producción.

## Checks ejecutados

- Build de `@shimano/shared` y `@shimano/db`: OK.
- Typecheck de `@shimano/api`: OK.
- Lint de `@shimano/api`: OK; queda únicamente el warning preexistente de
  `reparto.repository.ts` (`no-explicit-any`).
- Tests focalizados REC-03, cron e internal routes: **19 tests OK**.
- Test PG del worker de invariantes con todas las migraciones, incluida la
  nueva: **13 tests OK** (2 PG del archivo quedaron cubiertos por el modo
  `REQUIRE_PG=1`).
- Suite completa de `@shimano/api`: **79 archivos OK, 935 tests OK, 1 archivo
  y 18 tests skipped existentes**.
- Regresiones nuevas: soft 7d/hard 60d, entrega parcial, idempotencia,
  `dryRun`, fallo de snapshot con rollback, release manual y endpoint fail
  closed.

## No verificado todavía

- No se ejecutó el endpoint contra un PostgreSQL de staging con datos reales.
- No se validó el schedule en Cloud Scheduler ni se activó ningún escritor.
- No se midió conciliación de snapshots existentes ni se tocaron datos reales.

## Rollback

No hacer rollback sobre una base productiva sin revisar migraciones aplicadas.
Para volver atrás antes del cutover, no crear el job del scheduler y revertir
la PR. La migración es aditiva; si ya se aplicó en un entorno de prueba, se
debe restaurar ese entorno desde su snapshot o ejecutar un rollback SQL revisado
por el responsable de base de datos. Nunca borrar el historial `asig_ttl_log`.
