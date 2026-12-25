-- Control de dim_deposito contra los depósitos que usan los artículos y los documentos de SAP.
-- Todo tiene que dar 0.
WITH d AS (SELECT * FROM `app-vendedores-shimano.shimano_model.dim_deposito`),
usados AS (
  SELECT DISTINCT JSON_VALUE(l, '$.WarehouseCode') AS deposito
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw`, UNNEST(JSON_QUERY_ARRAY(lines_json)) AS l
  UNION DISTINCT
  SELECT DISTINCT deposito FROM `app-vendedores-shimano.shimano_app.sap_items_bike_raw`,
    UNNEST(JSON_KEYS(SAFE.PARSE_JSON(stock_by_warehouse_json), 1)) AS deposito
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT deposito) FROM d) AS repetidos,
  (SELECT COUNT(*) FROM usados LEFT JOIN d USING (deposito)
    WHERE usados.deposito IS NOT NULL AND d.deposito IS NULL) AS usados_que_faltan,
  (SELECT ABS(COUNTIF(vendible) - 2) FROM d) AS vendibles_de_mas_o_de_menos
