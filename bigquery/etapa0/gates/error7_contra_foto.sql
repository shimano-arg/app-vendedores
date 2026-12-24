-- Error 7: control independiente. La reconstrucción (vieja y arreglada) se calcula
-- en los mismos días que las fotos reales de backorder_daily_snapshot y se compara
-- con la foto. Generado desde respaldo_error7/ y nueva/ de v_backorder_reconstruido_mensual.
WITH vieja AS (SELECT mes_fin, SUM(pendiente_ars) ars FROM (
WITH meses AS (SELECT DISTINCT snapshot_date AS mes_fin FROM `app-vendedores-shimano.shimano_app.backorder_daily_snapshot`),
-- Lineas de SQ no canceladas (1 fila por doc_entry + LineNum).
sq_lineas AS (
  SELECT
    q.doc_entry                                                        AS sq_doc_entry,
    q.doc_date                                                         AS sq_doc_date,
    q.card_code,
    COALESCE(SAFE_CAST(JSON_VALUE(line, '$.LineNum') AS INT64), off)   AS sq_line_num,
    JSON_VALUE(line, '$.ItemCode')                                     AS item_code,
    SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64)               AS qty,
    SAFE_CAST(JSON_VALUE(line, '$.Price') AS FLOAT64)                  AS precio_unitario
  FROM `app-vendedores-shimano.shimano_app.sap_quotations_raw` q,
  UNNEST(JSON_EXTRACT_ARRAY(q.lines_json)) AS line WITH OFFSET off
  WHERE COALESCE(q.cancelled, 'tNO') = 'tNO'
    AND q.doc_date IS NOT NULL
    AND JSON_VALUE(line, '$.ItemCode') IS NOT NULL
    AND SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64) > 0
  -- Defensa contra filas raw repetidas (hoy WRITE_TRUNCATE, no deberia haber).
  QUALIFY ROW_NUMBER() OVER (
    PARTITION BY q.doc_entry,
                 COALESCE(SAFE_CAST(JSON_VALUE(line, '$.LineNum') AS INT64), off)) = 1
),
-- Fallback sin BaseLine: menor LineNum de la SQ con ese ItemCode.
sq_min_linea AS (
  SELECT sq_doc_entry, item_code, MIN(sq_line_num) AS sq_line_num
  FROM sq_lineas
  GROUP BY sq_doc_entry, item_code
),
-- Lineas de SO no canceladas que vienen de una SQ (BaseType 23).
so_lineas AS (
  SELECT
    o.doc_entry                                                        AS so_doc_entry,
    o.doc_date                                                         AS so_doc_date,
    COALESCE(SAFE_CAST(JSON_VALUE(line, '$.LineNum') AS INT64), off)   AS so_line_num,
    JSON_VALUE(line, '$.ItemCode')                                     AS item_code,
    SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64)               AS qty,
    SAFE_CAST(JSON_VALUE(line, '$.BaseEntry') AS INT64)                AS sq_doc_entry,
    SAFE_CAST(JSON_VALUE(line, '$.BaseLine') AS INT64)                 AS sq_base_line
  FROM `app-vendedores-shimano.shimano_app.sap_orders_raw` o,
  UNNEST(JSON_EXTRACT_ARRAY(o.lines_json)) AS line WITH OFFSET off
  WHERE COALESCE(o.cancelled, 'tNO') = 'tNO'
    AND o.doc_date IS NOT NULL
    AND SAFE_CAST(JSON_VALUE(line, '$.BaseType') AS INT64) = 23
    AND JSON_VALUE(line, '$.BaseEntry') IS NOT NULL
    AND SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64) > 0
  QUALIFY ROW_NUMBER() OVER (
    PARTITION BY o.doc_entry,
                 COALESCE(SAFE_CAST(JSON_VALUE(line, '$.LineNum') AS INT64), off)) = 1
),
-- Cantidad pasada a SO por linea de SQ y fecha de SO. Cada linea de SO
-- (doc_entry + LineNum unicos) apunta a UNA sola linea de SQ: no hay
-- duplicacion.
pasado_a_so AS (
  SELECT
    so.sq_doc_entry,
    COALESCE(so.sq_base_line, fb.sq_line_num) AS sq_line_num,
    so.so_doc_date,
    SUM(so.qty)                               AS qty_pasada
  FROM so_lineas so
  LEFT JOIN sq_min_linea fb
    ON fb.sq_doc_entry = so.sq_doc_entry
    AND fb.item_code = so.item_code
  WHERE COALESCE(so.sq_base_line, fb.sq_line_num) IS NOT NULL
  GROUP BY 1, 2, 3
),
-- Pendiente por linea de SQ y fin de mes, clamp a 0 por linea.
pendiente_linea AS (
  SELECT
    m.mes_fin,
    s.sq_doc_entry,
    s.sq_line_num,
    s.card_code,
    s.item_code,
    s.precio_unitario,
    GREATEST(s.qty - COALESCE(SUM(ps.qty_pasada), 0), 0) AS pendiente_uds
  FROM sq_lineas s
  JOIN meses m
    ON s.sq_doc_date <= m.mes_fin
  LEFT JOIN pasado_a_so ps
    ON ps.sq_doc_entry = s.sq_doc_entry
    AND ps.sq_line_num = s.sq_line_num
    AND ps.so_doc_date <= m.mes_fin
  GROUP BY m.mes_fin, s.sq_doc_entry, s.sq_line_num, s.card_code,
           s.item_code, s.precio_unitario, s.qty
),
prov_lookup AS (
  SELECT card_code, provincia AS provincia_raw
  FROM (
    SELECT card_code, provincia, priority,
           ROW_NUMBER() OVER (PARTITION BY card_code ORDER BY priority) AS rn
    FROM (
      SELECT
        JSON_VALUE(data, '$.cardCodeSap') AS card_code,
        UPPER(TRIM(JSON_VALUE(data, '$.provincia'))) AS provincia,
        1 AS priority
      FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
      WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') NOT IN ('(sin provincia)', '')
      UNION ALL
      SELECT
        JSON_VALUE(data, '$.sapCardCode') AS card_code,
        UPPER(TRIM(JSON_VALUE(data, '$.provincia'))) AS provincia,
        2 AS priority
      FROM `app-vendedores-shimano.shimano_app.client_master_raw_raw_latest`
      WHERE JSON_VALUE(data, '$.sapCardCode') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') NOT IN ('(sin provincia)', '')
    )
    WHERE card_code IS NOT NULL
  )
  WHERE rn = 1
),
cliente_app AS (
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(
      JSON_VALUE(data, '$.assignedVendor')
      IGNORE NULLS
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS assigned_vendor_app
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
)
SELECT
  p.mes_fin,
  p.item_code,
  p.card_code,
  ca.assigned_vendor_app                                                AS assigned_vendor,
  CASE
    WHEN prov.provincia_raw IN ('CIUDAD AUTÓNOMA DE BUENOS AIRES',
                                'CAPITAL FEDERAL',
                                'CIUDAD DE BUENOS AIRES') THEN 'CABA'
    WHEN prov.provincia_raw = 'CÓRDOBA'    THEN 'CORDOBA'
    WHEN prov.provincia_raw = 'ENTRE RÍOS' THEN 'ENTRE RIOS'
    WHEN prov.provincia_raw = 'TUCUMÁN'    THEN 'TUCUMAN'
    WHEN prov.provincia_raw = 'RÍO NEGRO'  THEN 'RIO NEGRO'
    WHEN prov.provincia_raw = 'NEUQUÉN'    THEN 'NEUQUEN'
    ELSE prov.provincia_raw
  END                                                                   AS provincia_cliente,
  it.familia_norm                                                       AS familia,
  SUM(p.pendiente_uds)                                                  AS pendiente_uds,
  SUM(p.pendiente_uds * COALESCE(p.precio_unitario, 0))                 AS pendiente_ars
FROM pendiente_linea p
-- INNER JOIN = solo pesca (mismo criterio que is_pesca en v_backorder_lineas).
JOIN `app-vendedores-shimano.shimano_app.v_sap_items_enriched` it
  ON it.item_code = p.item_code
LEFT JOIN prov_lookup prov
  ON prov.card_code = p.card_code
LEFT JOIN cliente_app ca
  ON ca.card_code = p.card_code
WHERE p.pendiente_uds > 0
  AND ca.assigned_vendor_app IS NOT NULL
-- Ordinales: evita ambiguedad entre alias y columnas homonimas de los joins.
GROUP BY 1, 2, 3, 4, 5, 6
) GROUP BY 1),
arreglada AS (SELECT mes_fin, SUM(pendiente_ars) ars FROM (
WITH meses AS (SELECT DISTINCT snapshot_date AS mes_fin FROM `app-vendedores-shimano.shimano_app.backorder_daily_snapshot`),
-- Lineas de SQ no canceladas (1 fila por doc_entry + LineNum).
sq_lineas AS (
  SELECT
    q.doc_entry                                                        AS sq_doc_entry,
    q.doc_date                                                         AS sq_doc_date,
    q.card_code,
    COALESCE(SAFE_CAST(JSON_VALUE(line, '$.LineNum') AS INT64), off)   AS sq_line_num,
    JSON_VALUE(line, '$.ItemCode')                                     AS item_code,
    SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64)               AS qty,
    -- Etapa 0, error 7 (fecha_cierre): oferta o linea cerrada = ultima modificacion;
    -- SAP no guarda la fecha de cierre. Antes quedaba pendiente para siempre (fecha_cierre).
    IF(q.document_status = 'bost_Close' OR JSON_VALUE(line, '$.LineStatus') = 'bost_Close', q.update_date, NULL) AS fecha_cierre,
    SAFE_CAST(JSON_VALUE(line, '$.Price') AS FLOAT64)                  AS precio_unitario
  FROM `app-vendedores-shimano.shimano_app.sap_quotations_raw` q,
  UNNEST(JSON_EXTRACT_ARRAY(q.lines_json)) AS line WITH OFFSET off
  WHERE COALESCE(q.cancelled, 'tNO') = 'tNO'
    AND q.doc_date IS NOT NULL
    AND JSON_VALUE(line, '$.ItemCode') IS NOT NULL
    AND SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64) > 0
  -- Defensa contra filas raw repetidas (hoy WRITE_TRUNCATE, no deberia haber).
  QUALIFY ROW_NUMBER() OVER (
    PARTITION BY q.doc_entry,
                 COALESCE(SAFE_CAST(JSON_VALUE(line, '$.LineNum') AS INT64), off)) = 1
),
-- Fallback sin BaseLine: menor LineNum de la SQ con ese ItemCode.
sq_min_linea AS (
  SELECT sq_doc_entry, item_code, MIN(sq_line_num) AS sq_line_num
  FROM sq_lineas
  GROUP BY sq_doc_entry, item_code
),
-- Lineas de SO no canceladas que vienen de una SQ (BaseType 23).
so_lineas AS (
  SELECT
    o.doc_entry                                                        AS so_doc_entry,
    o.doc_date                                                         AS so_doc_date,
    COALESCE(SAFE_CAST(JSON_VALUE(line, '$.LineNum') AS INT64), off)   AS so_line_num,
    JSON_VALUE(line, '$.ItemCode')                                     AS item_code,
    SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64)               AS qty,
    SAFE_CAST(JSON_VALUE(line, '$.BaseEntry') AS INT64)                AS sq_doc_entry,
    SAFE_CAST(JSON_VALUE(line, '$.BaseLine') AS INT64)                 AS sq_base_line
  FROM `app-vendedores-shimano.shimano_app.sap_orders_raw` o,
  UNNEST(JSON_EXTRACT_ARRAY(o.lines_json)) AS line WITH OFFSET off
  WHERE COALESCE(o.cancelled, 'tNO') = 'tNO'
    AND o.doc_date IS NOT NULL
    AND SAFE_CAST(JSON_VALUE(line, '$.BaseType') AS INT64) = 23
    AND JSON_VALUE(line, '$.BaseEntry') IS NOT NULL
    AND SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64) > 0
  QUALIFY ROW_NUMBER() OVER (
    PARTITION BY o.doc_entry,
                 COALESCE(SAFE_CAST(JSON_VALUE(line, '$.LineNum') AS INT64), off)) = 1
),
-- Cantidad pasada a SO por linea de SQ y fecha de SO. Cada linea de SO
-- (doc_entry + LineNum unicos) apunta a UNA sola linea de SQ: no hay
-- duplicacion.
pasado_a_so AS (
  SELECT
    so.sq_doc_entry,
    COALESCE(so.sq_base_line, fb.sq_line_num) AS sq_line_num,
    so.so_doc_date,
    SUM(so.qty)                               AS qty_pasada
  FROM so_lineas so
  LEFT JOIN sq_min_linea fb
    ON fb.sq_doc_entry = so.sq_doc_entry
    AND fb.item_code = so.item_code
  WHERE COALESCE(so.sq_base_line, fb.sq_line_num) IS NOT NULL
  GROUP BY 1, 2, 3
),
-- Pendiente por linea de SQ y fin de mes, clamp a 0 por linea.
pendiente_linea AS (
  SELECT
    m.mes_fin,
    s.sq_doc_entry,
    s.sq_line_num,
    s.card_code,
    s.item_code,
    s.precio_unitario,
    GREATEST(s.qty - COALESCE(SUM(ps.qty_pasada), 0), 0) AS pendiente_uds
  FROM sq_lineas s
  JOIN meses m
    ON s.sq_doc_date <= m.mes_fin
   AND (s.fecha_cierre IS NULL OR s.fecha_cierre > m.mes_fin)  -- error 7: fecha_cierre
  LEFT JOIN pasado_a_so ps
    ON ps.sq_doc_entry = s.sq_doc_entry
    AND ps.sq_line_num = s.sq_line_num
    AND ps.so_doc_date <= m.mes_fin
  GROUP BY m.mes_fin, s.sq_doc_entry, s.sq_line_num, s.card_code,
           s.item_code, s.precio_unitario, s.qty
),
prov_lookup AS (
  SELECT card_code, provincia AS provincia_raw
  FROM (
    SELECT card_code, provincia, priority,
           ROW_NUMBER() OVER (PARTITION BY card_code ORDER BY priority) AS rn
    FROM (
      SELECT
        JSON_VALUE(data, '$.cardCodeSap') AS card_code,
        UPPER(TRIM(JSON_VALUE(data, '$.provincia'))) AS provincia,
        1 AS priority
      FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
      WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') NOT IN ('(sin provincia)', '')
      UNION ALL
      SELECT
        JSON_VALUE(data, '$.sapCardCode') AS card_code,
        UPPER(TRIM(JSON_VALUE(data, '$.provincia'))) AS provincia,
        2 AS priority
      FROM `app-vendedores-shimano.shimano_app.client_master_raw_raw_latest`
      WHERE JSON_VALUE(data, '$.sapCardCode') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') NOT IN ('(sin provincia)', '')
    )
    WHERE card_code IS NOT NULL
  )
  WHERE rn = 1
),
cliente_app AS (
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(
      JSON_VALUE(data, '$.assignedVendor')
      IGNORE NULLS
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS assigned_vendor_app
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
)
SELECT
  p.mes_fin,
  p.item_code,
  p.card_code,
  ca.assigned_vendor_app                                                AS assigned_vendor,
  CASE
    WHEN prov.provincia_raw IN ('CIUDAD AUTÓNOMA DE BUENOS AIRES',
                                'CAPITAL FEDERAL',
                                'CIUDAD DE BUENOS AIRES') THEN 'CABA'
    WHEN prov.provincia_raw = 'CÓRDOBA'    THEN 'CORDOBA'
    WHEN prov.provincia_raw = 'ENTRE RÍOS' THEN 'ENTRE RIOS'
    WHEN prov.provincia_raw = 'TUCUMÁN'    THEN 'TUCUMAN'
    WHEN prov.provincia_raw = 'RÍO NEGRO'  THEN 'RIO NEGRO'
    WHEN prov.provincia_raw = 'NEUQUÉN'    THEN 'NEUQUEN'
    ELSE prov.provincia_raw
  END                                                                   AS provincia_cliente,
  it.familia_norm                                                       AS familia,
  SUM(p.pendiente_uds)                                                  AS pendiente_uds,
  SUM(p.pendiente_uds * COALESCE(p.precio_unitario, 0))                 AS pendiente_ars
FROM pendiente_linea p
-- INNER JOIN = solo pesca (mismo criterio que is_pesca en v_backorder_lineas).
JOIN `app-vendedores-shimano.shimano_app.v_sap_items_enriched` it
  ON it.item_code = p.item_code
LEFT JOIN prov_lookup prov
  ON prov.card_code = p.card_code
LEFT JOIN cliente_app ca
  ON ca.card_code = p.card_code
WHERE p.pendiente_uds > 0
  AND ca.assigned_vendor_app IS NOT NULL
-- Ordinales: evita ambiguedad entre alias y columnas homonimas de los joins.
GROUP BY 1, 2, 3, 4, 5, 6
) GROUP BY 1),
foto AS (SELECT snapshot_date AS mes_fin, SUM(pendiente_ars) ars FROM `app-vendedores-shimano.shimano_app.backorder_daily_snapshot` GROUP BY 1)
SELECT f.mes_fin AS fecha, ROUND(f.ars / 1e6, 1) AS foto_real_m, ROUND(v.ars / 1e6, 1) AS vieja_m,
  ROUND(a.ars / 1e6, 1) AS arreglada_m, ROUND(SAFE_DIVIDE(a.ars, f.ars), 2) AS arreglada_sobre_foto
FROM foto f LEFT JOIN vieja v USING (mes_fin) LEFT JOIN arreglada a USING (mes_fin)
ORDER BY fecha
