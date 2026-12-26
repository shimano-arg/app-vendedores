# Sincronizaciones a BigQuery y cómo pasan a las tablas nuevas

Relevamiento del **23/12/2026**, hecho desde el código del repo y comparado con
las escrituras reales de los últimos 30 días según el historial de BigQuery. No
se cambió ninguna sincronización.

Ya están optimizadas sobre las tablas de hoy: esa mejora tiene que pasar a las
tablas nuevas. Por cada tabla que se reemplace:

1. La tabla nueva se actualiza con la misma frecuencia o mejor, y solo con novedades.
2. Las dos escrituras conviven hasta que los números coinciden.
3. La escritura vieja se apaga cuando nadie lee la tabla vieja, y antes de borrarla.
   Si no, la sincronización falla o vuelve a crear la tabla.

**Horarios.** Están en hora de Argentina. Los workflows de GitHub no tienen
horario propio: los dispara `relojGithubCF` (cada 5 minutos) según la tabla
`TRABAJOS` de `functions/core/reloj-github-core.js`.

**Columna "Pasa a".** ⚠ marca las tablas que el plan reemplaza más adelante.
Sin marca, la tabla sigue como capa cruda.

## 1. Sync de SAP a BigQuery

**Proceso.** `scripts/sync_sap_to_bigquery.py`, que corre el workflow
`sync-sap-to-bigquery.yml`.

**Cuándo corre.**
- **Completa:** todos los días a las 22:30, con 12 meses de historia.
- **Novedades:** a las 07:30, 10:30, 13:30 y 16:30, de lunes a viernes.

**Cómo escribe en modo novedades.** Carga `<tabla>_novedades_stage` y después,
en una transacción, borra e inserta por clave en la tabla de destino
(`scripts/bq_incremental.py`).
- La ventana es: documentos con `UpdateDate` de los últimos 4 días, más los abiertos en SAP, más los que BigQuery tiene abiertos.
- En pagos, la ventana es `DocEntry` mayor al último cargado o `DocDate` de los últimos 10 días.
- Las tablas `_novedades_stage` no se borran: cada corrida las vacía.

| Tabla | Modo completa | Modo novedades | Intermedia | Pasa a |
|---|---|---|---|---|
| sap_invoices_raw | todo (12 meses) | por `doc_entry` | sap_invoices_raw_novedades_stage | ⚠ staging → fct_venta_linea y fct_documento_venta |
| sap_credit_notes_raw | todo (12 meses) | por `doc_entry` | sap_credit_notes_raw_novedades_stage | ⚠ staging → fct_venta_linea y fct_documento_venta |
| sap_quotations_raw | todo | por `doc_entry` | sap_quotations_raw_novedades_stage | ⚠ no se modela (regla 9). Se apaga cuando ninguna vista la lea |
| sap_orders_raw | todo | por `doc_entry` | sap_orders_raw_novedades_stage | ⚠ staging → fct_orden_linea |
| sap_purchase_orders_raw | todo | por `doc_entry` | sap_purchase_orders_raw_novedades_stage | ⚠ staging → fct_compra_linea |
| sap_deliveries_raw | todo (12 meses) | por `doc_entry` | sap_deliveries_raw_novedades_stage | ⚠ staging → fct_remito_linea |
| sap_returns_raw | todo (12 meses) | por `doc_entry` | sap_returns_raw_novedades_stage | ⚠ staging → fct_remito_linea |
| sap_incoming_payments_raw | todo (12 meses) | por `doc_entry` | sap_incoming_payments_raw_novedades_stage | ⚠ fct_cobro |
| sap_payment_checks_raw | todo | por `payment_doc_entry` | sap_payment_checks_raw_novedades_stage | ⚠ fct_cheque |
| sap_incoming_payment_invoices_raw | todo | por `payment_doc_entry` | sap_incoming_payment_invoices_raw_novedades_stage | ⚠ fct_cobro_aplicacion |
| sap_purchase_delivery_notes_raw | todo (12 meses) | también todo | – | ⚠ staging → fct_recepcion_linea. Tiene 0 filas desde el 02/09: su staging queda vacío y **sin probar con datos** |
| sap_inventory_gen_entries_raw | todo (12 meses) | también todo | – | ⚠ staging → fct_recepcion_linea (a confirmar) |
| sap_inventory_transfers_raw | todo (12 meses) | también todo | – | staging. **El plan no la menciona: hay que decidir su destino.** SAP manda el tipo de documento base como texto (`Default`, `InventoryTransferRequest`, `Empty`): en el staging `base_type` queda vacío en esas líneas; el texto sigue en la cruda |
| sap_deposits_raw | todo (12 meses) | también todo | – | ⚠ fct_deposito |
| sap_deposit_checks_raw | todo | también todo | – | ⚠ fct_deposito y fct_cheque (el depósito del cheque) |
| sap_bp_raw | todo | también todo | – | ⚠ dim_cliente |
| sap_items_raw | todo | también todo | – | ⚠ dim_producto y fct_stock_diario |
| sap_items_bike_raw | todo | también todo | – | ⚠ dim_producto |
| sap_banks_raw | todo | también todo | – | ⚠ dim_banco |
| targets_raw (de Firestore) | todo | también todo | – | ⚠ fct_objetivo_vendedor_mes |
| vdi_target_altas_raw (de Firestore) | todo | también todo | – | ⚠ fct_objetivo_vendedor_mes |
| campaigns_raw (de Firestore) | todo | también todo | – | ⚠ dim_campania |
| waitlist_raw (de Firestore) | todo | también todo | – | ⚠ fct_lista_espera_linea |
| backorder_dashboard_actual | se recrea desde v_backorder_dashboard | igual, en cada corrida | – | ⚠ fct_backorder_diario |
| backorder_reconstruido_mensual | se recrea solo si la corrida pasa las 23:00 | – | – | ⚠ fct_backorder_diario |
| backorder_daily_snapshot | reemplaza el día de hoy, solo si la corrida pasa las 23:00 | – | copia de backorder_dashboard_actual | ⚠ fct_backorder_diario |

**Aviso.** La foto diaria del backorder depende de que la corrida completa, que
arranca a las 22:30, llegue al paso de backorder después de las 23:00. En los
últimos 30 días se guardó en solo 11 días. fct_backorder_diario tiene que tener
su propio horario y una alerta si falta un día.

## 2. Cloud Functions

Las funciones de segunda generación corren sobre Cloud Run. Por eso, en el
historial, la carga de facturas cada 5 minutos aparece como "Cloud Run".

| Tabla | Función (archivo) | Frecuencia | Modo | Intermedia | Pasa a |
|---|---|---|---|---|---|
| sap_invoices_raw, sap_credit_notes_raw | `syncInvoicesBqIncrementalCF` (`functions/index.js`, `functions/core/sync-invoices-bq-incremental-core.js`) | cada 5 minutos | solo novedades: `UpdateDate` desde ayer; borra e inserta por `doc_entry` y rango de `doc_date` en una transacción; solo los documentos cuya huella cambió, con repaso completo cada 6 h | sap_invoices_delta_stage y sap_credit_notes_delta_stage (no se borran) | ⚠ staging → fct_venta_linea y fct_documento_venta. Es la demora máxima que hoy ve la app (5 min): el modelo tiene que igualarla |
| shimano_stg.sap_facturas_lineas, sap_notas_credito_lineas | `stagingAppBqCF` (`functions/core/staging-sap-core.js`) | cada 5 minutos, solo si cambió la tabla cruda; a las 23, control de todas | solo novedades: compara `_sync_timestamp` y cantidad de líneas por `doc_entry`; borra e inserta en una transacción los documentos distintos; con más de 1.000 distintos (carga completa de la noche) se rearma | – | staging de fct_venta_linea y fct_documento_venta. Suma hasta 5 minutos a la demora de la tabla cruda: antes de que la app la lea (etapa 5) hay que encadenarla a la carga |
| shimano_stg.sap_ordenes_lineas, sap_entregas_lineas, sap_devoluciones_lineas | `stagingAppBqCF` (igual que las facturas) | igual | igual | – | staging de fct_orden_linea y fct_remito_linea |
| shimano_stg.sap_compras_lineas, sap_recepciones_lineas, sap_entradas_lineas, sap_transferencias_lineas | `stagingAppBqCF` (igual que las facturas) | igual | igual | – | staging de fct_compra_linea y fct_recepcion_linea. **El destino de las transferencias sigue sin decidir**: se preparan porque hoy las lee v_entradas_stock. Entradas y transferencias se cargan enteras en cada corrida del sync, así que cada una reescribe todos sus documentos |
| client_applications_vigente | `refrescarVigentesBqCF` (`functions/core/vigentes-bq-core.js`) | cada 60 minutos, solo si cambió el historial de Firestore; a las 23 siempre | todo (se recrea desde client_applications_raw_raw_latest) | – | ⚠ staging de la app (etapa 2), para no armarla dos veces |
| shimano_stg.app_pedidos | `stagingAppBqCF` (`functions/core/staging-app-core.js`) | cada 5 minutos; a las 23, control contra el historial | solo novedades: `APPENDS` sobre pedidos_raw_raw_changelog y MERGE por `document_name`; se rearma completa si el control da diferencias o si pasaron 6 días sin correr | – | staging de fct_pedido_app_linea y fct_backorder_diario. pedidos_raw_raw_changelog sigue como crudo |
| shimano_stg.app_visitas | `stagingAppBqCF` (`functions/core/staging-app-core.js`) | cada 5 minutos; a las 23, control contra el historial | igual que app_pedidos, sobre visits_raw_raw_changelog | – | staging de las visitas. visits_raw_raw_changelog sigue como crudo |
<<<<<<< HEAD
| shimano_stg.app_clientes, app_rendiciones, app_campanias (**preparadas, sin desplegar**) | `stagingAppBqCF` (`functions/core/staging-app-core.js`) | cada 5 minutos; a las 23, control contra el historial | igual que app_pedidos, sobre client_master, rendiciones y campaigns_raw_raw_changelog. En clientes la clave es `document_id`: 2 clientes con acentos tienen dos `document_name` | – | staging de dim_cliente y map_cliente_vendedor, fct_rendicion y dim_campania. Los historiales siguen como crudo |
| shimano_stg.app_altas (**vista preparada, sin crear**) | la mantiene `refrescarVigentesBqCF`, a través de client_applications_vigente | la de client_applications_vigente | vista, no copia datos. No trae las altas borradas | – | staging de dim_lead. fct_lead_evento sale del historial, que sí tiene los borrados |
| shimano_model: dim_fecha, dim_tipo_cambio, dim_banco, dim_deposito (**preparadas, sin crear**) | `modeloBqCF` (`functions/core/modelo-core.js`) | cada 5 minutos, solo si cambió una fuente; al cambiar el día, todas | todo: catálogos chicos cuya fuente también se recarga entera | `_nueva_<tabla>`, se borra al publicar | modelo (etapa 3) |
=======
| shimano_stg.app_clientes, app_rendiciones, app_campanias | `stagingAppBqCF` (`functions/core/staging-app-core.js`) | cada 5 minutos; a las 23, control contra el historial | igual que app_pedidos, sobre client_master, rendiciones y campaigns_raw_raw_changelog. En clientes la clave es `document_id`: 2 clientes con acentos tienen dos `document_name` | – | staging de dim_cliente y map_cliente_vendedor, fct_rendicion y dim_campania. Los historiales siguen como crudo |
| shimano_stg.app_altas (vista) | la mantiene `refrescarVigentesBqCF`, a través de client_applications_vigente | la de client_applications_vigente | vista, no copia datos. No trae las altas borradas | – | staging de dim_lead. fct_lead_evento sale del historial, que sí tiene los borrados |
>>>>>>> origin/main
| recomendados_historial | `calcularRecomendadosCF` | todos los días a las 05:00 | reemplaza la partición del día | – | **El plan no la menciona**: es de la app, quedaría fuera del modelo |

## 3. Otros procesos automáticos

| Tabla | Proceso (archivo) | Frecuencia | Modo | Intermedia | Pasa a |
|---|---|---|---|---|---|
| sales_plan_rows | `scripts/sync_sales_plan_to_bigquery.py` (workflow `sync-sales-plan-to-bq.yml`) | todos los días a las 00:20 | todo | – | ⚠ fct_plan_ventas (quedarse con la última carga por mes) |
| sap_tipo_cambio_raw | `scripts/backfill_sap_ortt.py` (workflow `sync-sap-ortt-daily.yml`) | todos los días a las 11:00 | novedades: MERGE por fecha y moneda, ventana de 45 días | `_tmp_sap_tipo_cambio_staging` (se borra) | ⚠ dim_tipo_cambio |
| (vista) dim_tipo_cambio | el mismo script la recrea en cada corrida | todos los días a las 11:00 | – | – | ⚠ Se jubila en la etapa 6. Antes hay que sacar este paso del script, o la vuelve a crear |
| costo_snapshot_semanal | `scripts/snapshot_avgprice_sl.py` (workflow `snapshot-avgprice-sl.yml`) | lunes a la 01:00 | agrega la semana (borra e inserta esa semana) | – | ⚠ fct_stock_diario |
| wa_agent.bo_snapshot_latest | bot de WhatsApp en Cloud Run (**su código no está en este repo**) | unas 13 veces por día desde el 21/12 (528 en los últimos 30 días) | todo (se recrea) | – | ⚠ fct_backorder_diario |
| wa_agent.bo_snapshot_failures | bot de WhatsApp (probablemente; ver la etapa 1) | solo cuando falla la validación de la foto | – | – | ⚠ alerta de fct_backorder_diario |
| *_raw_raw_changelog (7 colecciones) | extensión de exportación de Firestore (7 instancias, `firebase.json` y `extensions/*.env`) | continua, un evento por cambio | agrega | – | siguen como crudo |

## 4. Escrituras manuales

No corren solas. Hay que saber que existen, porque al correrlas pisan o vuelven
a crear tablas.

- `bigquery/compare_vs_paiva.py` escribe `_tmp_paiva_sep2026`, que se da de baja en la etapa 1.
- `scripts/build_geo_localidad_departamento.py` escribe `geo_departamentos_ref` (se da de baja en la etapa 1) y `geo_localidad_departamento` (en uso).
- `bigquery/geo_overrides.sql` recrea `geo_overrides_clientes`.
- Hay cargas iniciales en `scripts/apply_*.py`, `deploy_waitlist_view.py` y `bootstrap_targets_to_bigquery.py`.
- `scripts/patch_paid_to_date.py` corrige `sap_invoices_raw` y por defecto solo prueba. `scripts/sync_invoices_only.py` tiene la escritura bloqueada.
- `vendedor_aliases`, `vendedores_dim` y `vendedor_overrides` se cargan a mano: no hay escritor en el repo. Pasan a map_vendedor_alias, dim_vendedor y map_cliente_vendedor. `vendedor_overrides` se elimina al terminar la migración (regla 4).

## 5. ¿Alguna escribe en los objetos de la etapa 1?

Ninguna sincronización automática escribe en los 23 objetos que se dan de baja.
En los últimos 30 días, la única escritura sobre uno de ellos fue una carga
manual de `wa_agent.master_clientes_sap` el 01/12, que es la copia estática.

Hay que tener en cuenta lo siguiente:

- `shimano_app.sap_clients_raw_raw_changelog` y `sap_clients_raw_raw_latest` los escribía la instancia `sap-clients-bq` de la extensión. Se desinstaló el 23/12/2026, antes de dar de baja los dos objetos.
- `shimano_app.campaigns_raw_raw_latest` la mantiene la instancia `campaigns-bq`, que sigue en uso. Por eso salió de la lista de la etapa 1.
- `firestore_export.*` no lo escribe ninguna instancia: las 6 instancias activas exportan a `shimano_app`. La de `sap_clients` y las 4 viejas con error se desinstalaron el 23/12/2026.

## 6. Qué no lleva tabla de staging (24/12/2026)

Estas tablas crudas ya vienen con una fila por línea y sin claves repetidas (medido el 24/12/2026:
0 repetidos en todas), y la carga las reemplaza por clave. Una copia en `shimano_stg` no agregaría
nada: las etapas 3 y 4 las leen directo.

- Cobros: sap_incoming_payments_raw, sap_incoming_payment_invoices_raw, sap_payment_checks_raw, sap_deposits_raw y sap_deposit_checks_raw.
- Copias completas de la app, sin historial de cambios: waitlist_raw, targets_raw y vdi_target_altas_raw. No tienen marca de borrado: lo borrado deja de figurar.
- Maestros de SAP: sap_bp_raw, sap_items_raw, sap_items_bike_raw, sap_banks_raw y sap_tipo_cambio_raw.

Las ofertas (sap_quotations_raw) tampoco llevan staging, por la regla 9. Su carga sigue como hoy.
