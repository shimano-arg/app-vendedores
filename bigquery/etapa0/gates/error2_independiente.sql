-- Control independiente: la vista de la extensión de Firestore (_raw_latest)
-- ya descarta los borrados; tienen que coincidir en cantidad y en ids.
SELECT
  (SELECT COUNT(*) FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`) AS raw_latest,
  (SELECT COUNT(*) FROM (
     SELECT application_id FROM `app-vendedores-shimano.shimano_app.client_applications_view`
     EXCEPT DISTINCT SELECT document_id FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`)) AS en_vista_no_en_raw_latest,
  (SELECT COUNT(*) FROM (
     SELECT document_id FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
     EXCEPT DISTINCT SELECT application_id FROM `app-vendedores-shimano.shimano_app.client_applications_view`)) AS en_raw_latest_no_en_vista,
  (SELECT COUNT(*) FROM (SELECT document_id, timestamp FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_changelog`
     GROUP BY 1, 2 HAVING COUNT(*) > 1)) AS empates_de_timestamp
