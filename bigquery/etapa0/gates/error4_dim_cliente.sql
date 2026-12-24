-- Error 4: v_dim_cliente contra el vendedor de v_ventas_lineas (ultima venta 2026 de cada cliente).
WITH vl AS (
  SELECT card_code, ARRAY_AGG(vendedor_key ORDER BY doc_date DESC LIMIT 1)[OFFSET(0)] AS vk
  FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas`
  WHERE doc_date >= '2026-01-01' GROUP BY 1
), alta AS (
  SELECT DISTINCT JSON_VALUE(data, '$.cardCodeSap') AS card_code
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.assignedVendor') IS NOT NULL
)
SELECT
  COUNT(*) AS clientes_dim,
  COUNTIF(d.vendedor_key != 'SIN_ASIGNAR') AS dim_con_vendedor,
  COUNTIF(a.card_code IS NOT NULL) AS dim_con_alta_con_vendedor,
  COUNTIF(vl.card_code IS NOT NULL) AS con_ventas_2026,
  COUNTIF(vl.card_code IS NOT NULL AND vl.vk != 'SIN_ASIGNAR') AS ventas_2026_con_vendedor_en_ventas,
  COUNTIF(vl.card_code IS NOT NULL AND d.vendedor_key != 'SIN_ASIGNAR') AS ventas_2026_con_vendedor_en_dim,
  COUNTIF(vl.card_code IS NOT NULL AND vl.vk != d.vendedor_key) AS ventas_2026_distinto
FROM `app-vendedores-shimano.shimano_app.v_dim_cliente` d
LEFT JOIN vl ON vl.card_code = d.card_code
LEFT JOIN alta a ON a.card_code = d.card_code
