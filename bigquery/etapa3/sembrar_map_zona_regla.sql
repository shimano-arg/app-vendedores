-- Siembra de map_zona_regla. NO correr sin el OK. Se corre UNA sola vez: después se edita a mano en BigQuery.
-- Con IF NOT EXISTS, volver a correrla no pisa los cambios hechos a mano.
-- Son las reglas de v_dim_zona_cliente. Los clientes asignados a mano se leen del texto de esa vista:
-- el repo es público y no puede llevar sus códigos. Correrla ANTES de cambiar la vista.
-- Gana la prioridad más baja que cumpla todas sus condiciones; una condición vacía no filtra.
CREATE TABLE IF NOT EXISTS `app-vendedores-shimano.shimano_model.map_zona_regla` (
  prioridad INT64 NOT NULL, card_code STRING, provincia_codigo STRING, vendedor_key STRING,
  patron_localidad STRING, cp_desde INT64, cp_hasta INT64,
  subzona STRING NOT NULL, zona STRING NOT NULL, zona_vendedor STRING NOT NULL, orden_zona INT64 NOT NULL
) OPTIONS (description = 'Asignación manual: reglas de zona de Pesca. Gana la prioridad más baja que cumpla todas sus condiciones (vacía = no filtra). patron_localidad es una expresión regular sobre la localidad en mayúsculas y sin acentos. Clave: prioridad.')
AS
WITH vista AS (
  SELECT view_definition AS texto
  FROM `app-vendedores-shimano.shimano_app.INFORMATION_SCHEMA.VIEWS`
  WHERE table_name = 'v_dim_zona_cliente'
),
a_mano AS (
  SELECT REGEXP_EXTRACT(par, r"card_code = '(\w+)'") AS card_code,
    REGEXP_EXTRACT(par, r"THEN '([^']+)'") AS subzona
  FROM vista, UNNEST(REGEXP_EXTRACT_ALL(texto, r"WHEN card_code = '\w+' THEN '[^']+'")) AS par
  UNION ALL
  SELECT codigo, 'Sin zona'
  FROM vista, UNNEST(REGEXP_EXTRACT_ALL(
    REGEXP_EXTRACT(texto, r"WHEN card_code IN \(([^)]+)\) THEN NULL"), r"'(\w+)'")) AS codigo
),
reglas AS (
  SELECT 100 + ROW_NUMBER() OVER (ORDER BY card_code) AS prioridad, card_code,
    CAST(NULL AS STRING) AS provincia_codigo, CAST(NULL AS STRING) AS vendedor_key,
    CAST(NULL AS STRING) AS patron_localidad, CAST(NULL AS INT64) AS cp_desde, CAST(NULL AS INT64) AS cp_hasta, subzona
  FROM a_mano
  UNION ALL
  -- Provincias enteras.
  SELECT 200 + SAFE_CAST(provincia_codigo AS INT64), NULL, provincia_codigo, NULL, NULL, NULL, NULL, subzona
  FROM UNNEST([
    STRUCT('10' AS provincia_codigo, 'Catamarca' AS subzona), ('14', 'Córdoba'), ('18', 'Corrientes'),
    ('22', 'Chaco'), ('26', 'Chubut'), ('30', 'Entre Ríos'), ('34', 'Formosa'), ('38', 'Jujuy'),
    ('42', 'La Pampa'), ('46', 'La Rioja'), ('50', 'Mendoza'), ('54', 'Misiones'), ('58', 'Neuquén'),
    ('62', 'Río Negro'), ('66', 'Salta'), ('70', 'San Juan'), ('74', 'San Luis'), ('78', 'Santa Cruz'),
    ('82', 'Santa Fe'), ('86', 'Santiago del Estero'), ('90', 'Tucumán'), ('94', 'Tierra del Fuego')
  ])
  UNION ALL
  -- Buenos Aires (06) y CABA (02): por vendedor y, adentro, por localidad o código postal.
  SELECT prioridad, NULL, provincia_codigo, vendedor_key, patron_localidad, cp_desde, cp_hasta, subzona
  FROM UNNEST([
    STRUCT(300 AS prioridad, '06' AS provincia_codigo, 'MAURICIO_GIL' AS vendedor_key,
      CAST(NULL AS STRING) AS patron_localidad, CAST(NULL AS INT64) AS cp_desde, CAST(NULL AS INT64) AS cp_hasta,
      'Norte de Buenos Aires' AS subzona),
    (310, '06', 'FEDERICO_CASTELANELLI', r'LANUS|PI.EYRO|WILDE|BERNAL|QUILMES|BERAZATEGUI|LOMAS DE|LLAVALLOL|MARMOL|BURZACO|GLEW', NULL, NULL, 'GBA Sur'),
    (311, '06', 'FEDERICO_CASTELANELLI', r'LA PLATA|GORINA|ENSENADA|EL CRUCE|MAGDALENA|BRANDSEN', NULL, NULL, 'La Plata'),
    (312, '06', 'FEDERICO_CASTELANELLI', r'CA.UELAS|LOBOS|DEL MONTE|GENERAL BELGRANO|CHASCOMUS|NAVARRO|SALADILLO', NULL, NULL, 'Cuenca del Salado'),
    (313, '06', 'FEDERICO_CASTELANELLI', r'JUNIN|GILES|9 DE JULIO|CHIVILCOY|BRAGADO', NULL, NULL, 'Oeste'),
    (314, '06', 'FEDERICO_CASTELANELLI', r'MAR DEL PLATA|NECOCHEA|GESELL|MADARIAGA|MAR DE AJO|LOBERIA', NULL, NULL, 'Costa'),
    (315, '06', 'FEDERICO_CASTELANELLI', r'TANDIL|OLAVARRIA|JUAREZ|TRES ARROYOS|CLAROMECO|MONTE HERMOSO|PIGUE|BAHIA', NULL, NULL, 'Centro-Sur')
  ])
  UNION ALL
  SELECT r.prioridad + p.suma, NULL, p.codigo, 'GONZALO_DE_LA_ROSA', NULL, r.desde, r.hasta, r.subzona
  FROM UNNEST([
    STRUCT(400 AS prioridad, 1000 AS desde, 1499 AS hasta, 'CABA' AS subzona),
    (401, 1619, 1619, 'Corredor Norte'), (402, 1623, 1623, 'Corredor Norte'), (403, 1625, 1625, 'Corredor Norte'),
    (404, 1629, 1629, 'Corredor Norte'), (405, 1631, 1631, 'Corredor Norte'), (406, 1667, 1667, 'Corredor Norte'),
    (407, 2804, 2804, 'Corredor Norte'), (408, 2814, 2814, 'Corredor Norte'),
    (409, 1663, 1663, 'GBA Oeste'), (410, 6700, 6700, 'GBA Oeste'), (411, 1700, 1799, 'GBA Oeste'),
    (412, 0, 9999, 'GBA Norte')
  ]) r
  CROSS JOIN UNNEST([STRUCT('06' AS codigo, 0 AS suma), ('02', 50)]) p
),
zonas AS (
  SELECT * FROM UNNEST([
    STRUCT(1 AS orden_zona, 'Federico' AS zona_vendedor, 'Buenos Aires: sur, oeste y costa' AS zona,
      ['GBA Sur', 'Cuenca del Salado', 'La Plata', 'Oeste', 'Centro-Sur', 'Costa'] AS subzonas),
    (2, 'Gonzalo', 'CABA y GBA norte y oeste', ['CABA', 'Corredor Norte', 'GBA Oeste', 'GBA Norte']),
    (3, 'Pachi', 'Centro y Litoral Norte', ['Córdoba', 'Corrientes', 'Chaco', 'San Luis', 'Misiones', 'Formosa']),
    (4, 'Mauricio', 'Santa Fe, Entre Ríos y norte de Bs. As.', ['Santa Fe', 'Norte de Buenos Aires', 'Entre Ríos']),
    (5, 'Ioannis', 'Mendoza, La Pampa y Patagonia',
      ['Neuquén', 'Chubut', 'Río Negro', 'Tierra del Fuego', 'Mendoza', 'Santa Cruz', 'La Pampa']),
    (6, 'Santiago', 'Noroeste y San Juan',
      ['Salta', 'Tucumán', 'La Rioja', 'San Juan', 'Jujuy', 'Santiago del Estero', 'Catamarca']),
    (7, 'Sin zona', 'Sin zona', ['Sin zona'])
  ])
)
SELECT r.*, z.zona, z.zona_vendedor, z.orden_zona
FROM reglas r JOIN zonas z ON r.subzona IN UNNEST(z.subzonas);
