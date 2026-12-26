-- Siembra de map_vendedor_alias. NO correr sin el OK. Se corre UNA sola vez: después se edita a mano en BigQuery.
-- Con IF NOT EXISTS, volver a correrla no pisa los cambios hechos a mano.
-- Sale de vendedor_aliases. Se agregan los códigos de SAP de las personas que usan la app, para que
-- nadie tenga dos claves. Los de vendedores_dim no sirven: están corridos en uno.
CREATE TABLE IF NOT EXISTS `app-vendedores-shimano.shimano_model.map_vendedor_alias` (
  alias STRING NOT NULL, vendedor_key STRING NOT NULL
) OPTIONS (description = 'Asignación manual: nombre, email o código de SAP (SAP_<código>), en mayúsculas y sin espacios en las puntas, hacia el vendedor. Clave: alias. Reglas 10 y 11 de REGLAS.md (22/12/2026).')
AS
SELECT DISTINCT
  UPPER(TRIM(alias)) AS alias,
  IF(UPPER(TRIM(alias)) = 'EMPLEADO', 'EMPLEADO', vendedor_key) AS vendedor_key
FROM `app-vendedores-shimano.shimano_app.vendedor_aliases`
WHERE NULLIF(TRIM(alias), '') IS NOT NULL
UNION ALL
SELECT * FROM UNNEST([
  STRUCT('SAP_49' AS alias, 'GONZALO_DE_LA_ROSA' AS vendedor_key),
  ('SAP_50', 'MAURICIO_GIL'),
  ('SAP_51', 'IOANNIS_PALKOUDAKIS'),
  ('SAP_52', 'SANTIAGO_ESTEBAN'), -- lo comparte con PACHI
  ('SAP_53', 'FEDERICO_CASTELANELLI'),
  ('SAP_54', 'MARTIN_BOIERO'),
  ('SAP_57', 'DIEGO_VALSI'),
  ('SAP_58', 'JONATHAN'),
  -- 19 es genérico y -1 es "ningún vendedor".
  ('SAP_19', 'SIN_ASIGNAR'),
  ('SAP_-1', 'SIN_ASIGNAR')
]);
