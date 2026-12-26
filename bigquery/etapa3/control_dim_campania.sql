-- Control de dim_campania contra campaigns_raw. Todo tiene que dar 0.
-- campaigns_raw se recarga con el sync de SAP: una campaña recién cambiada puede figurar distinta por un rato.
WITH c AS (SELECT * FROM `app-vendedores-shimano.shimano_model.dim_campania`),
r AS (SELECT * FROM `app-vendedores-shimano.shimano_app.campaigns_raw`)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT campaign_id) FROM c) AS repetidas,
  (SELECT COUNT(*) FROM c FULL OUTER JOIN r USING (campaign_id) WHERE c.objetivo_tipo IS NULL OR r.target_type IS NULL) AS faltan_o_sobran,
  (SELECT COUNT(*) FROM c JOIN r USING (campaign_id)
    WHERE c.nombre IS DISTINCT FROM r.name OR c.fecha_inicio IS DISTINCT FROM r.start_date OR c.fecha_fin IS DISTINCT FROM r.end_date
      OR c.objetivo IS DISTINCT FROM r.target_amount OR c.objetivo_tipo IS DISTINCT FROM r.target_type
      OR c.alcance IS DISTINCT FROM r.scope OR (c.archivada_en IS NOT NULL) != r.archived
      OR ARRAY_TO_STRING(c.alcance_valores, '|') != ARRAY_TO_STRING(JSON_VALUE_ARRAY(r.scope_values_json), '|')) AS con_diferencia
