-- Control de dim_banco contra dim_bancos. Todo tiene que dar 0.
WITH d AS (SELECT bank_code, nombre FROM `app-vendedores-shimano.shimano_model.dim_banco`),
v AS (SELECT bank_code, bank_name FROM `app-vendedores-shimano.shimano_app.dim_bancos`)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT bank_code) FROM d) AS repetidos,
  (SELECT COUNT(*) FROM (SELECT * FROM d EXCEPT DISTINCT SELECT * FROM v)) AS solo_en_modelo,
  (SELECT COUNT(*) FROM (SELECT * FROM v EXCEPT DISTINCT SELECT * FROM d)) AS solo_en_vista
