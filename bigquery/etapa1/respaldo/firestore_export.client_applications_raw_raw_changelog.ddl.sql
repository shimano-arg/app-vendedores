-- Respaldo etapa 1: DDL de producción al 23/12/2026 (INFORMATION_SCHEMA.TABLES.ddl).
-- Solo documenta la estructura: la tabla se renombra, no se borra, y vuelve con baja.py volver.
CREATE TABLE `app-vendedores-shimano.firestore_export.client_applications_raw_raw_changelog`
(
  timestamp TIMESTAMP NOT NULL OPTIONS(description="The commit timestamp of this change in Cloud Firestore. If the operation is IMPORT, this timestamp is epoch to ensure that any operation on an imported document supersedes the IMPORT."),
  event_id STRING NOT NULL OPTIONS(description="The ID of the document change event that triggered the Cloud Function created by the extension. Empty for imports."),
  document_name STRING NOT NULL OPTIONS(description="The full name of the changed document, for example, projects/collection/databases/(default)/documents/users/me)."),
  operation STRING NOT NULL OPTIONS(description="One of CREATE, UPDATE, IMPORT, or DELETE."),
  data STRING OPTIONS(description="The full JSON representation of the document state after the indicated operation is applied. This field will be null for DELETE operations."),
  old_data STRING OPTIONS(description="The full JSON representation of the document state before the indicated operation is applied. This field will be null for CREATE operations."),
  document_id STRING OPTIONS(description="The document id as defined in the firestore database.")
)
OPTIONS(
  friendly_name="client_applications_raw_raw_changelog"
);
