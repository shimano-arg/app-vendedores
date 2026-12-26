-- Control de puente_campania_articulo contra campaigns_raw y dim_campania. Todo tiene que dar 0.
WITH p AS (SELECT campaign_id, item_code FROM `app-vendedores-shimano.shimano_model.puente_campania_articulo`),
r AS (SELECT DISTINCT campaign_id, UPPER(TRIM(s)) AS item_code
  FROM `app-vendedores-shimano.shimano_app.campaigns_raw`, UNNEST(JSON_VALUE_ARRAY(skus_json)) AS s)
SELECT
  (SELECT COUNT(*) FROM p) - (SELECT COUNT(*) FROM (SELECT DISTINCT * FROM p)) AS repetidos,
  (SELECT COUNT(*) FROM (SELECT * FROM p EXCEPT DISTINCT SELECT * FROM r)) AS solo_en_modelo,
  (SELECT COUNT(*) FROM (SELECT * FROM r EXCEPT DISTINCT SELECT * FROM p)) AS solo_en_cruda,
  (SELECT COUNT(*) FROM p LEFT JOIN `app-vendedores-shimano.shimano_model.dim_campania` c USING (campaign_id)
    WHERE c.campaign_id IS NULL) AS sin_campania
