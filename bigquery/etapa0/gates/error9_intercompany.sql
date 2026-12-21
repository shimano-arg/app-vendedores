-- Error 9: empresas del grupo en dim_intercompany y su efecto en v_facturas_sap_base.
WITH ic AS (SELECT card_code FROM `app-vendedores-shimano.shimano_app.dim_intercompany`),
-- Alcance: solo ve empresas del grupo con codigo CS... y nombre SHIMANO. Las de otra marca
-- (LAZER, ELITE) se mantienen a mano; el 21/12/2026 una busqueda amplia por nombre no encontro otras.
grupo AS (
  SELECT card_code FROM `app-vendedores-shimano.shimano_app.sap_bp_raw`
  WHERE STARTS_WITH(card_code, 'CS') AND UPPER(card_name) LIKE 'SHIMANO%'
)
SELECT 'dim_intercompany' AS medida, COUNT(*) AS valor, CAST(NULL AS FLOAT64) AS ars FROM ic
UNION ALL SELECT 'codigos_repetidos', COUNT(*) - COUNT(DISTINCT card_code), NULL FROM ic
UNION ALL SELECT 'grupo_en_sap_fuera_de_la_lista', COUNT(*), NULL FROM grupo WHERE card_code NOT IN (SELECT card_code FROM ic)
UNION ALL SELECT 'lista_que_no_existe_en_sap', COUNT(*), NULL FROM ic WHERE NOT EXISTS (SELECT 1 FROM `app-vendedores-shimano.shimano_app.sap_bp_raw` bp WHERE bp.card_code = ic.card_code)
UNION ALL SELECT 'docs_intercompany', COUNTIF(es_intercompany), ROUND(SUM(IF(es_intercompany, saldo_ars, 0)))
  FROM `app-vendedores-shimano.shimano_app.v_facturas_sap_base`
UNION ALL SELECT 'docs_total', COUNT(*), ROUND(SUM(saldo_ars)) FROM `app-vendedores-shimano.shimano_app.v_facturas_sap_base`
UNION ALL SELECT 'docs_grupo_no_marcados', COUNTIF(NOT es_intercompany), ROUND(SUM(IF(NOT es_intercompany, saldo_ars, 0)))
  FROM `app-vendedores-shimano.shimano_app.v_facturas_sap_base` WHERE card_code IN (SELECT card_code FROM grupo)
ORDER BY 1
