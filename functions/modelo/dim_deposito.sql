-- SAP informa todos los depósitos en cada artículo: alcanza con los de Pesca.
-- El nombre del depósito todavía no llega a BigQuery.
WITH codigos AS (
  SELECT DISTINCT deposito
  FROM `app-vendedores-shimano.shimano_app.sap_items_raw`,
    UNNEST(JSON_KEYS(SAFE.PARSE_JSON(stock_by_warehouse_json), 1)) AS deposito
)
SELECT
  deposito,
  CAST(NULL AS STRING) AS nombre,
  deposito IN ('10', '11') AS vendible,
  CASE deposito WHEN '11' THEN 'PESCA' WHEN '10' THEN 'BIKE' END AS division
FROM codigos
