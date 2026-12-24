-- Control de shimano_stg.app_visitas contra las vistas de hoy. Todo tiene que dar 0.
-- Si entró una visita entre la carga y el control puede dar 1 o 2: repetir a los 5 minutos.
WITH stg AS (SELECT * FROM `app-vendedores-shimano.shimano_stg.app_visitas`),
vivos AS (SELECT document_id, timestamp, operation, data FROM stg WHERE NOT borrado),
vista AS (SELECT document_id, timestamp, operation, data FROM `app-vendedores-shimano.shimano_app.visits_raw_raw_latest`),
visitas AS (
  SELECT document_id AS id, JSON_VALUE(data, '$.vendor') AS vendedor, JSON_VALUE(data, '$.tienda') AS tienda,
    SAFE.PARSE_DATE('%Y-%m-%d', SUBSTR(JSON_VALUE(data, '$.fecha'), 1, 10)) AS fecha,
    COALESCE(JSON_VALUE(data, '$.interactionType'), 'visita') AS interaccion
  FROM vivos
  UNION ALL
  SELECT visita_id, vendedor, tienda, fecha_visita, interaction_type
  FROM `app-vendedores-shimano.shimano_app.v_visitas`
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT document_name) FROM stg) AS repetidos,
  (SELECT COUNT(*) FROM (SELECT * FROM vivos EXCEPT DISTINCT SELECT * FROM vista)) AS solo_en_staging,
  (SELECT COUNT(*) FROM (SELECT * FROM vista EXCEPT DISTINCT SELECT * FROM vivos)) AS solo_en_vista,
  (SELECT COUNT(*) FROM (
    SELECT id FROM visitas GROUP BY id
    HAVING COUNT(*) != 2 OR COUNT(DISTINCT TO_JSON_STRING(STRUCT(vendedor, tienda, fecha, interaccion))) != 1
  )) AS visitas_con_diferencia
