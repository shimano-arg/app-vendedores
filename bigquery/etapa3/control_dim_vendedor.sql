-- Control de dim_vendedor. Todo tiene que dar 0.
WITH d AS (SELECT * FROM `app-vendedores-shimano.shimano_model.dim_vendedor`),
v AS (SELECT * FROM `app-vendedores-shimano.shimano_app.v_dim_vendedor`)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT vendedor_key) FROM d) AS repetidos,
  (SELECT COUNT(*) FROM v LEFT JOIN d USING (vendedor_key)
    WHERE d.vendedor_key IS NULL OR d.nombre != v.nombre OR d.activo != v.activo) AS distintos_a_la_vista,
  -- Un código de SAP con dos claves solo vale si una declara que lo comparte.
  (SELECT COUNT(*) FROM (SELECT codigo_sap FROM d WHERE codigo_sap IS NOT NULL AND comparte_codigo_con IS NULL
    GROUP BY 1 HAVING COUNT(*) > 1)) AS codigos_con_dos_personas,
  (SELECT COUNT(DISTINCT b.sales_person_code) FROM `app-vendedores-shimano.shimano_app.sap_bp_raw` b
    LEFT JOIN d ON d.codigo_sap = b.sales_person_code
    WHERE b.sales_person_code IS NOT NULL AND b.sales_person_code NOT IN (19, -1)
      AND d.codigo_sap IS NULL) AS codigos_sin_vendedor
