-- Control de shimano_stg.app_clientes contra las vistas de hoy. Todo tiene que dar 0.
-- Si entró un cambio entre la carga y el control puede dar 1 o 2: repetir a los 5 minutos.
-- client_master_view saca los borrados ANTES de elegir la última versión, así que sigue mostrando
-- clientes ya borrados (el mismo defecto que el error 2 en las altas).
-- client_master_raw_raw_latest repite 2 clientes: la extensión escribió mal su document_name en un
-- cambio y quedó además la versión vieja. Se compara con la última de cada document_id.
-- Las dos columnas defecto_* cuentan esos casos. Son defectos de las vistas de hoy, no del
-- staging, y pueden no dar 0 (el 24/12/2026: 1 y 2).
WITH stg AS (SELECT * FROM `app-vendedores-shimano.shimano_stg.app_clientes`),
vivos AS (SELECT document_id, timestamp, operation, data FROM stg WHERE NOT borrado),
vista AS (SELECT document_id, timestamp, operation, data FROM `app-vendedores-shimano.shimano_app.client_master_raw_raw_latest`
  WHERE TRUE
  QUALIFY ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY timestamp DESC) = 1),
maestro AS (
  SELECT doc_id, vendor, address, cli_tipo, credito_cheque_ars
  FROM `app-vendedores-shimano.shimano_app.client_master_view`
),
clientes AS (
  SELECT document_id AS id, JSON_VALUE(data, '$.vendor') AS vendedor, JSON_VALUE(data, '$.address') AS direccion,
    JSON_VALUE(data, '$.cliTipo') AS tipo, CAST(JSON_VALUE(data, '$.creditoCheque') AS NUMERIC) AS credito
  FROM vivos
  UNION ALL
  SELECT * FROM maestro
  WHERE doc_id NOT IN (SELECT document_id FROM stg WHERE borrado)
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT document_id) FROM stg) AS repetidos,
  (SELECT COUNT(*) FROM (SELECT * FROM vivos EXCEPT DISTINCT SELECT * FROM vista)) AS solo_en_staging,
  (SELECT COUNT(*) FROM (SELECT * FROM vista EXCEPT DISTINCT SELECT * FROM vivos)) AS solo_en_vista,
  (SELECT COUNT(*) FROM (
    SELECT id FROM clientes GROUP BY id
    HAVING COUNT(*) != 2 OR COUNT(DISTINCT TO_JSON_STRING(STRUCT(vendedor, direccion, tipo, credito))) != 1
  )) AS clientes_con_diferencia,
  (SELECT COUNT(*) FROM maestro WHERE doc_id IN (SELECT document_id FROM stg WHERE borrado)) AS defecto_borrados_en_la_vista,
  (SELECT COUNT(*) - COUNT(DISTINCT document_id)
    FROM `app-vendedores-shimano.shimano_app.client_master_raw_raw_latest`) AS defecto_repetidos_en_la_vista
