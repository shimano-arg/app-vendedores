# Mejoras de velocidad del backend

Registro de cada mejora: qué cambió, cómo se apaga, la medición de antes y la
de después. Las mediciones que dependen de producción las completa quien
publica.

| # | Mejora | PR | Interruptor | Antes | Después | Pendiente |
|---|---|---|---|---|---|---|
| 2 | Borrado de la carga incremental de facturas por lista de documentos y rango de fechas; tablas particionadas por mes de `doc_date` y agrupadas por `doc_entry` | #1782 | `feature_flags.invoices_bq_borrado_rango_disabled = true` vuelve al borrado anterior | ~409 MiB por borrado, ~293 GiB por semana (7 días al 21/12/2026) | a completar una semana después de particionar | correr `bigquery/mejoras-velocidad/02_particionar_facturas.sql` |
| 7 | De noche (20 a 8) y los domingos, tres procesos programados bajan el ritmo: planificador cada 15 min (antes cada 1), stock cada 20 (antes 5; no más de 20 porque la confirmación usa la foto de stock solo si tiene menos de 30 min cuando SAP no responde), control de salud de SAP cada 30 (antes 5). En horario, igual que antes | (este PR) | `feature_flags.horario_habil_disabled = true` vuelve a correr todo como antes | 10.080 + 2.016 + 2.016 corridas por semana (por horario) | estimado ~4.700 + ~1.150 + ~1.050; a medir en Cloud Monitoring, ejecuciones por función | el respaldo de lista de espera de GitHub queda para después de la mudanza |
| 4 | Consulta rápida del Planner y lecturas de sapProxy reusan una sesión de SAP guardada por proceso (sin Login y Logout por vuelta; vence a los 25 min, con un reintento si SAP la da por vencida). Los envíos de ofertas (POST/PATCH) siguen con login y logout propios. El pool que usan confirmación de pedidos y stock queda igual. sapProxy hace sus lecturas de Firestore en paralelo después del límite y registra `durMs` y `login` | (este PR) | `feature_flags.sap_session_pool_disabled = true` vuelve a login por llamada | Planner: un login por vuelta (~860 por día hábil, ~2,4 s cada uno según `app_config/sap_sl_health.latencyMs`); sapProxy: entre 7 y 71 llamadas por día (14 al 17/12) | a medir: logins del Planner y `durMs` de `sapProxy OK` en Logs Explorer | lo del token del navegador y los demás procesos programados quedan afuera |

## Cómo medir

Bytes por borrado de la carga incremental: bloque "MEDICIÓN" de
`bigquery/mejoras-velocidad/02_particionar_facturas.sql`. La función también
deja en el log `syncInvoicesBqIncrementalCF upsert` los bytes facturados de
cada escritura (`totalBytesBilled`, `mib`, `porRango`).
