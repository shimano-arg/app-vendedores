-- Control de map_zona_regla. Todo tiene que dar 0. El resultado por cliente lo mira control_dim_cliente.sql.
WITH r AS (SELECT * FROM `app-vendedores-shimano.shimano_model.map_zona_regla`),
hoy AS (SELECT DISTINCT zona, subzona, zona_vendedor, orden_zona FROM `app-vendedores-shimano.shimano_app.v_dim_zona_cliente`)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT prioridad) FROM r) AS prioridades_repetidas,
  (SELECT ABS(COUNTIF(card_code IS NOT NULL) - 7) FROM r) AS asignados_a_mano_que_faltan,
  (SELECT COUNTIF((cp_desde IS NULL) != (cp_hasta IS NULL) OR cp_desde > cp_hasta) FROM r) AS rangos_mal,
  (SELECT COUNT(*) FROM hoy LEFT JOIN (SELECT DISTINCT zona, subzona, zona_vendedor, orden_zona FROM r) n
    USING (zona, subzona, zona_vendedor, orden_zona) WHERE n.zona IS NULL) AS zonas_de_hoy_que_faltan
