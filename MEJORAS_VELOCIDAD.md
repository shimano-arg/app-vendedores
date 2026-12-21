# Mejoras de velocidad del backend

Registro de cada mejora: qué cambió, cómo se apaga, la medición de antes y la
de después. Las mediciones que dependen de producción las completa quien
publica.

| # | Mejora | PR | Interruptor | Antes | Después | Pendiente |
|---|---|---|---|---|---|---|
| 2 | Borrado de la carga incremental de facturas por lista de documentos y rango de fechas; tablas particionadas por mes de `doc_date` y agrupadas por `doc_entry` | (este PR) | `feature_flags.invoices_bq_borrado_rango_disabled = true` vuelve al borrado anterior | ~409 MiB por borrado, ~293 GiB por semana (7 días al 21/12/2026) | a completar una semana después de particionar | correr `bigquery/mejoras-velocidad/02_particionar_facturas.sql` |

## Cómo medir

Bytes por borrado de la carga incremental: bloque "MEDICIÓN" de
`bigquery/mejoras-velocidad/02_particionar_facturas.sql`. La función también
deja en el log `syncInvoicesBqIncrementalCF upsert` los bytes facturados de
cada escritura (`totalBytesBilled`, `mib`, `porRango`).
