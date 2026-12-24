-- Error 5: control independiente de v_conversion_leads_mensual.
-- No reusa la lógica de la vista: parte de client_applications_vigente (fichas
-- vivas) y busca, código por código, el primer evento del historial que lo trae.
-- Tiene que dar una sola fila con diferencias = 0 y total_vista = clientes.
WITH fichas AS (
  SELECT document_id, JSON_VALUE(data, '$.cardCodeSap') AS cod,
    COALESCE(NULLIF(JSON_VALUE(data, '$.assignedVendor'), ''), '(SIN ASIGNAR)') AS vendedor
  FROM `app-vendedores-shimano.shimano_app.client_applications_vigente`
  WHERE JSON_VALUE(data, '$.status') = 'approved'
    AND NULLIF(JSON_VALUE(data, '$.cardCodeSap'), '') IS NOT NULL
),
primero AS (
  SELECT f.vendedor, f.cod, FORMAT_TIMESTAMP('%Y-%m', c.timestamp) AS mes
  FROM fichas f
  JOIN `app-vendedores-shimano.shimano_app.client_applications_raw_raw_changelog` c USING (document_id)
  WHERE JSON_VALUE(c.data, '$.cardCodeSap') = f.cod
    AND NOT STARTS_WITH(f.vendedor, 'ADMIN_')
  QUALIFY ROW_NUMBER() OVER (PARTITION BY f.cod ORDER BY c.timestamp) = 1
),
esperado AS (SELECT mes, vendedor, COUNT(*) AS n FROM primero GROUP BY mes, vendedor),
vista AS (
  SELECT FORMAT_DATE('%Y-%m', mes) AS mes, assigned_vendor AS vendedor, conversiones_mes AS n
  FROM `app-vendedores-shimano.shimano_app.v_conversion_leads_mensual`
)
SELECT
  COUNTIF(IFNULL(e.n, 0) != IFNULL(v.n, 0)) AS diferencias,
  SUM(v.n) AS total_vista,
  (SELECT COUNT(*) FROM primero) AS clientes
FROM esperado e FULL OUTER JOIN vista v USING (mes, vendedor)
