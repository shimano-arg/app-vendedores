-- Error 2, gate (a)(b)(c): client_applications_view solo con altas vivas.
WITH ult AS (
  SELECT document_id, operation
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_changelog`
  QUALIFY ROW_NUMBER() OVER (PARTITION BY document_id ORDER BY timestamp DESC) = 1
)
SELECT
  (SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_app.client_applications_view`) AS filas_vista,
  (SELECT COUNTIF(operation != 'DELETE') FROM ult) AS altas_vivas,
  (SELECT COUNT(*) - COUNT(DISTINCT application_id) FROM `app-vendedores-shimano.shimano_app.client_applications_view`) AS ids_repetidos,
  (SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_app.client_applications_view` v
     JOIN ult ON ult.document_id = v.application_id WHERE ult.operation = 'DELETE') AS borradas_en_vista
