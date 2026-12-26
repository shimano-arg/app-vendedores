-- Control de dim_lead contra v_leads_detalle, que solo trae las aprobadas. Todo tiene que dar 0,
-- menos informar_*.
WITH l AS (
  SELECT *, COALESCE(card_code, CONCAT('LEAD_', application_id)) AS clave
  FROM `app-vendedores-shimano.shimano_model.dim_lead`
),
v AS (SELECT * FROM `app-vendedores-shimano.shimano_app.v_leads_detalle`)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT application_id) FROM l) AS repetidas,
  (SELECT ABS((SELECT COUNT(*) FROM l) - (SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_stg.app_altas`))) AS faltan_o_sobran,
  (SELECT COUNT(*) FROM v LEFT JOIN l ON l.clave = UPPER(v.card_code) OR l.clave = v.card_code
    WHERE l.clave IS NULL OR l.estado != 'approved') AS solo_en_vista,
  (SELECT COUNT(*) FROM v JOIN l ON l.clave = v.card_code
    WHERE l.vendedor_key != v.vendedor_key AND l.vendedor_key != 'EMPLEADO') AS vendedor_distinto,
  (SELECT COUNTIF(provincia_codigo IS NULL) FROM l) AS informar_sin_provincia,
  (SELECT COUNTIF(creada_en IS NULL) FROM l) AS informar_sin_fecha_de_creacion
