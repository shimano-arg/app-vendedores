-- Error 8: v_deuda_facturas_detalle por estado y vendedor (se corre antes y después).
-- filas_repetidas cuenta documentos (factura o nota de crédito) que aparecen más de una vez.
WITH v AS (SELECT * FROM `app-vendedores-shimano.shimano_app.v_deuda_facturas_detalle`)
SELECT 'TOTAL' AS estado, '' AS vendedor_key, COUNT(*) AS filas, ROUND(SUM(saldo_ars)) AS saldo_ars,
  COUNT(*) - COUNT(DISTINCT FORMAT('%t-%d', estado = 'NOTA DE CREDITO', doc_entry)) AS filas_repetidas
FROM v
UNION ALL
SELECT estado, vendedor_key, COUNT(*), ROUND(SUM(saldo_ars)), NULL FROM v GROUP BY 1, 2
ORDER BY estado = 'TOTAL' DESC, estado, saldo_ars DESC
