-- Siembra de map_provincia_alias. NO correr sin el OK. Se corre UNA sola vez: después se edita a mano en BigQuery.
-- Con IF NOT EXISTS, volver a correrla no pisa los cambios hechos a mano.
-- El texto se compara en mayúsculas y sin acentos.
CREATE TABLE IF NOT EXISTS `app-vendedores-shimano.shimano_model.map_provincia_alias` (
  alias STRING NOT NULL, provincia_codigo STRING NOT NULL
) OPTIONS (description = 'Asignación manual: texto de provincia, en mayúsculas y sin acentos, hacia el código INDEC de dim_geografia. Clave: alias.')
AS
SELECT * FROM UNNEST([
  STRUCT('CABA' AS alias, '02' AS provincia_codigo),
  ('CAPITAL FEDERAL', '02'), ('CIUDAD AUTONOMA DE BUENOS AIRES', '02'), ('CIUDAD DE BUENOS AIRES', '02'),
  ('BUENOS AIRES', '06'), ('CATAMARCA', '10'), ('CORDOBA', '14'), ('CORRIENTES', '18'),
  ('CHACO', '22'), ('CHUBUT', '26'), ('ENTRE RIOS', '30'), ('FORMOSA', '34'), ('JUJUY', '38'),
  ('LA PAMPA', '42'), ('LA RIOJA', '46'), ('MENDOZA', '50'), ('MISIONES', '54'), ('NEUQUEN', '58'),
  ('RIO NEGRO', '62'), ('SALTA', '66'), ('SAN JUAN', '70'), ('SAN LUIS', '74'), ('SANTA CRUZ', '78'),
  ('SANTA FE', '82'), ('SANTIAGO DEL ESTERO', '86'), ('TUCUMAN', '90'), ('TIERRA DEL FUEGO', '94')
]);
