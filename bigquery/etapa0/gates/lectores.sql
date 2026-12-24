-- Quién leyó la vista @vista en los últimos 30 días, por cuenta.
-- Reconoce el nombre con o sin comillas invertidas por parte (como escribe
-- Power BI) y sin dataset. Solo ve trabajos facturados en este proyecto y
-- región: un lector que factura en otro proyecto no aparece.
SELECT SPLIT(user_email, '@')[OFFSET(0)] AS cuenta, COUNT(*) AS consultas,
  FORMAT_TIMESTAMP('%d/%m %H:%M', MAX(creation_time), 'America/Argentina/Buenos_Aires') AS ultima
FROM `region-southamerica-east1`.INFORMATION_SCHEMA.JOBS_BY_PROJECT
WHERE creation_time > TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 DAY)
  AND job_type = 'QUERY' AND state = 'DONE'
  AND REGEXP_CONTAINS(query, CONCAT(r'(?i)(^|[^a-z0-9_])`?', @vista, r'`?([^a-z0-9_]|$)'))
  AND NOT REGEXP_CONTAINS(query, r'(?i)INFORMATION_SCHEMA')
GROUP BY 1 ORDER BY 2 DESC
