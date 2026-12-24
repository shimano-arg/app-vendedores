-- Error 7: totales de v_backorder_reconstruido_mensual por fin de mes (se corre antes y después).
SELECT mes_fin, COUNT(*) AS filas, ROUND(SUM(pendiente_uds)) AS uds, ROUND(SUM(pendiente_ars)) AS ars
FROM `app-vendedores-shimano.shimano_app.v_backorder_reconstruido_mensual`
GROUP BY mes_fin
ORDER BY mes_fin
