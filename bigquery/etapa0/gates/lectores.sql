-- Quién leyó la vista @vista en los últimos 30 días (consultas que la nombran), por cuenta.
SELECT SPLIT(user_email, '@')[OFFSET(0)] AS cuenta, COUNT(*) AS consultas,
  FORMAT_TIMESTAMP('%d/%m %H:%M', MAX(creation_time), 'America/Argentina/Buenos_Aires') AS ultima
FROM `region-southamerica-east1`.INFORMATION_SCHEMA.JOBS_BY_PROJECT
WHERE creation_time > TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 DAY)
  AND job_type = 'QUERY' AND state = 'DONE'
  AND REGEXP_CONTAINS(query, CONCAT(r'(?i)shimano_app\.', @vista, r'\b'))
  AND NOT REGEXP_CONTAINS(query, r'(?i)INFORMATION_SCHEMA')
GROUP BY 1 ORDER BY 2 DESC
