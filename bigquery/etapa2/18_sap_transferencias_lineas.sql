-- Etapa 2, transferencias de stock de SAP: primera carga (el dataset shimano_stg ya existe). NO correr sin el OK.
-- El SQL de la tabla es el mismo que usa stagingAppBqCF (lo controla un test).
-- Vuelta atrás: 18_sap_transferencias_lineas_vuelta_atras.sql.
CREATE OR REPLACE TABLE `app-vendedores-shimano.shimano_stg.sap_transferencias_lineas`
CLUSTER BY doc_entry
OPTIONS (description = 'Staging: transferencias de stock de SAP, una fila por línea (clave: doc_entry, line_num), sin documentos repetidos. Incluye los anulados (columna cancelled). Sin reglas de negocio. La escribe stagingAppBqCF desde sap_inventory_transfers_raw.')
AS SELECT
  SAFE_CAST(d.doc_type AS STRING) AS doc_type,
  SAFE_CAST(d.doc_entry AS INT64) AS doc_entry,
  SAFE_CAST(d.doc_num AS INT64) AS doc_num,
  SAFE_CAST(d.doc_date AS DATE) AS doc_date,
  SAFE_CAST(d.doc_due_date AS DATE) AS doc_due_date,
  SAFE_CAST(d.document_status AS STRING) AS document_status,
  SAFE_CAST(d.cancelled AS STRING) AS cancelled,
  SAFE_CAST(d.card_code AS STRING) AS card_code,
  SAFE_CAST(d.card_name AS STRING) AS card_name,
  SAFE_CAST(d.doc_currency AS STRING) AS doc_currency,
  SAFE_CAST(d.doc_rate AS FLOAT64) AS doc_rate,
  SAFE_CAST(d.doc_total AS FLOAT64) AS doc_total,
  SAFE_CAST(d.doc_total_fc AS FLOAT64) AS doc_total_fc,
  SAFE_CAST(d.discount_percent AS FLOAT64) AS discount_percent,
  SAFE_CAST(d.total_discount AS FLOAT64) AS total_discount,
  SAFE_CAST(d.paid_to_date AS FLOAT64) AS paid_to_date,
  SAFE_CAST(d.sales_person_code AS INT64) AS sales_person_code,
  SAFE_CAST(d.payment_group_code AS INT64) AS payment_group_code,
  SAFE_CAST(d.series AS INT64) AS series,
  SAFE_CAST(d.fol_num_from AS INT64) AS fol_num_from,
  SAFE_CAST(d.fol_num_to AS INT64) AS fol_num_to,
  SAFE_CAST(d.folio_pref AS STRING) AS folio_pref,
  SAFE_CAST(d.comments AS STRING) AS comments,
  SAFE_CAST(d.jrnl_memo AS STRING) AS jrnl_memo,
  SAFE_CAST(d.create_date AS DATE) AS create_date,
  SAFE_CAST(d.update_date AS DATE) AS update_date,
  SAFE_CAST(d.lines_count AS INT64) AS lines_count,
  SAFE_CAST(d._sync_timestamp AS TIMESTAMP) AS _sync_timestamp,
  SAFE_CAST(JSON_VALUE(l, '$.LineNum') AS INT64) AS line_num,
  JSON_VALUE(l, '$.ItemCode') AS item_code,
  JSON_VALUE(l, '$.ItemDescription') AS item_description,
  SAFE_CAST(JSON_VALUE(l, '$.Quantity') AS FLOAT64) AS quantity,
  SAFE_CAST(JSON_VALUE(l, '$.InventoryQuantity') AS FLOAT64) AS inventory_quantity,
  SAFE_CAST(JSON_VALUE(l, '$.RemainingOpenQuantity') AS FLOAT64) AS remaining_open_quantity,
  SAFE_CAST(JSON_VALUE(l, '$.Price') AS FLOAT64) AS price,
  JSON_VALUE(l, '$.Currency') AS line_currency,
  SAFE_CAST(JSON_VALUE(l, '$.DiscountPercent') AS FLOAT64) AS line_discount_percent,
  SAFE_CAST(JSON_VALUE(l, '$.LineTotal') AS FLOAT64) AS line_total,
  SAFE_CAST(JSON_VALUE(l, '$.OpenAmount') AS FLOAT64) AS open_amount,
  SAFE_CAST(JSON_VALUE(l, '$.GrossBuyPrice') AS FLOAT64) AS gross_buy_price,
  JSON_VALUE(l, '$.PriceSource') AS price_source,
  JSON_VALUE(l, '$.COGSCostingCode3') AS cogs_costing_code3,
  JSON_VALUE(l, '$.WarehouseCode') AS warehouse_code,
  JSON_VALUE(l, '$.FromWarehouseCode') AS from_warehouse_code,
  JSON_VALUE(l, '$.LineStatus') AS line_status,
  SAFE_CAST(JSON_VALUE(l, '$.BaseType') AS INT64) AS base_type,
  SAFE_CAST(JSON_VALUE(l, '$.BaseEntry') AS INT64) AS base_entry,
  SAFE_CAST(JSON_VALUE(l, '$.BaseLine') AS INT64) AS base_line,
  SAFE_CAST(JSON_VALUE(l, '$.ShipDate') AS DATE) AS ship_date,
  SAFE_CAST(JSON_VALUE(l, '$.U_reqDate') AS DATE) AS u_req_date,
  SAFE_CAST(JSON_VALUE(l, '$.U_posDate') AS DATE) AS u_pos_date,
  SAFE_CAST(JSON_VALUE(l, '$.U_proDate') AS DATE) AS u_pro_date,
  CURRENT_TIMESTAMP() AS _loaded_at
FROM (
  SELECT * FROM `app-vendedores-shimano.shimano_app.sap_inventory_transfers_raw`
  WHERE TRUE
  QUALIFY ROW_NUMBER() OVER (PARTITION BY doc_entry ORDER BY _sync_timestamp DESC) = 1
) d, UNNEST(JSON_QUERY_ARRAY(d.lines_json)) AS l;
