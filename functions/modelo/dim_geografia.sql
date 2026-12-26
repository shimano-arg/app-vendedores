SELECT * FROM UNNEST([
  STRUCT('02' AS provincia_codigo, 'CABA' AS provincia, 'AMBA' AS region),
  ('06', 'BUENOS AIRES', 'CENTRO'), ('10', 'CATAMARCA', 'NOA'), ('14', 'CORDOBA', 'CENTRO'),
  ('18', 'CORRIENTES', 'NEA'), ('22', 'CHACO', 'NEA'), ('26', 'CHUBUT', 'PATAGONIA'),
  ('30', 'ENTRE RIOS', 'CENTRO'), ('34', 'FORMOSA', 'NEA'), ('38', 'JUJUY', 'NOA'),
  ('42', 'LA PAMPA', 'CENTRO'), ('46', 'LA RIOJA', 'CUYO'), ('50', 'MENDOZA', 'CUYO'),
  ('54', 'MISIONES', 'NEA'), ('58', 'NEUQUEN', 'PATAGONIA'), ('62', 'RIO NEGRO', 'PATAGONIA'),
  ('66', 'SALTA', 'NOA'), ('70', 'SAN JUAN', 'CUYO'), ('74', 'SAN LUIS', 'CUYO'),
  ('78', 'SANTA CRUZ', 'PATAGONIA'), ('82', 'SANTA FE', 'CENTRO'), ('86', 'SANTIAGO DEL ESTERO', 'NOA'),
  ('90', 'TUCUMAN', 'NOA'), ('94', 'TIERRA DEL FUEGO', 'PATAGONIA')
])
