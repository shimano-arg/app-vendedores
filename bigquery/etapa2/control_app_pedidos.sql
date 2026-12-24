-- Control de shimano_stg.app_pedidos contra las vistas de hoy. Todo tiene que dar 0.
-- Si entró un pedido entre la carga y el control puede dar 1 o 2: repetir a los 5 minutos.
WITH stg AS (SELECT * FROM `app-vendedores-shimano.shimano_stg.app_pedidos`),
vivos AS (SELECT document_id, timestamp, operation, data FROM stg WHERE NOT borrado),
vista AS (SELECT document_id, timestamp, operation, data FROM `app-vendedores-shimano.shimano_app.pedidos_raw_raw_latest`),
lineas AS (
  SELECT document_id, i, JSON_VALUE(l, '$.code') AS sku,
    SAFE_CAST(JSON_VALUE(l, '$.qty') AS FLOAT64) AS cantidad,
    SAFE_CAST(JSON_VALUE(l, '$.qty') AS FLOAT64) * SAFE_CAST(JSON_VALUE(l, '$.precio') AS FLOAT64) AS importe
  FROM vivos, UNNEST(JSON_EXTRACT_ARRAY(data, '$.lines')) AS l WITH OFFSET AS i
  UNION ALL
  SELECT pedido_id, line_idx, sku, cantidad, subtotal_linea
  FROM `app-vendedores-shimano.shimano_app.v_pedidos_lines_base`
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT document_name) FROM stg) AS repetidos,
  (SELECT COUNT(*) FROM (SELECT * FROM vivos EXCEPT DISTINCT SELECT * FROM vista)) AS solo_en_staging,
  (SELECT COUNT(*) FROM (SELECT * FROM vista EXCEPT DISTINCT SELECT * FROM vivos)) AS solo_en_vista,
  (SELECT COUNT(*) FROM (
    SELECT document_id, i FROM lineas GROUP BY document_id, i
    HAVING COUNT(*) != 2 OR COUNT(DISTINCT TO_JSON_STRING(STRUCT(sku, cantidad, importe))) != 1
  )) AS lineas_con_diferencia
