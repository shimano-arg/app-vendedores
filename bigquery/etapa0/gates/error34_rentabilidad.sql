-- Errores 3 y 4: vendedor en rentabilidad (noviembre 2026, mes cerrado) y en v_dim_cliente.
WITH vl AS (  -- vendedor por cliente segun v_ventas_lineas en noviembre
  SELECT card_code, ANY_VALUE(vendedor_key) AS vk, COUNT(DISTINCT vendedor_key) AS n_vk
  FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas`
  WHERE doc_date BETWEEN '2026-11-01' AND '2026-11-30' GROUP BY 1
),
r AS (
  SELECT 'pesca' AS vista, card_code, doc_date, vendedor_key, venta_neta_ars FROM `app-vendedores-shimano.shimano_app.v_rentabilidad_pesca`
  WHERE doc_date BETWEEN '2026-11-01' AND '2026-11-30'
  UNION ALL
  SELECT 'bike', card_code, doc_date, vendedor_key, venta_neta_ars FROM `app-vendedores-shimano.shimano_app.v_rentabilidad_bike`
  WHERE doc_date BETWEEN '2026-11-01' AND '2026-11-30'
)
SELECT vista, COUNT(*) AS filas, ROUND(SUM(venta_neta_ars)) AS venta_neta_ars,
  ROUND(100 * SUM(IF(r.vendedor_key != 'SIN_ASIGNAR', venta_neta_ars, 0)) / SUM(venta_neta_ars), 1) AS pct_importe_con_vendedor,
  COUNT(DISTINCT IF(vl.vk IS NOT NULL AND vl.n_vk = 1 AND vl.vk != r.vendedor_key, r.card_code, NULL)) AS clientes_distinto_a_ventas,
  COUNT(DISTINCT IF(vl.vk IS NOT NULL AND vl.n_vk = 1, r.card_code, NULL)) AS clientes_comparables
FROM r LEFT JOIN vl USING (card_code)
GROUP BY 1
UNION ALL
SELECT 'v_dim_cliente', COUNT(*), COUNT(DISTINCT UPPER(TRIM(card_code))),
  ROUND(100 * COUNTIF(vendedor_key != 'SIN_ASIGNAR') / COUNT(*), 1),
  COUNTIF(vendedor_key = 'SIN_ASIGNAR'),
  COUNTIF(cli_tipo IS NOT NULL OR last_visit_fecha IS NOT NULL OR credito_cheque_ars IS NOT NULL)
FROM `app-vendedores-shimano.shimano_app.v_dim_cliente`
ORDER BY 1
