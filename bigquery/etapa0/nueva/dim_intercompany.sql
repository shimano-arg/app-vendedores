CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.dim_intercompany`
AS SELECT card_code, card_name FROM UNNEST([
  STRUCT('CSIC0001'     AS card_code, 'SHIMANO INC.'         AS card_name),
  STRUCT('CSUR0001',     'SHIMANO URUGUAY'),
  STRUCT('CSEU0001',     'SHIMANO EUROPE B.V.'),
  STRUCT('CSPL0001',     'SHIMANO SINGAPORE'),
  STRUCT('CSPH0001',     'SHIMANO PHILIPINE'),
  STRUCT('CLAZER000001', 'LAZER SPORT NV'),
  STRUCT('C55000003548', 'ELITE S.R.L. ITALY'),
  -- Etapa 0, error 9: empresas del grupo que existian en SAP y faltaban.
  STRUCT('CSBE0001',     'SHIMANO BENELUX B V'),
  STRUCT('CSCH0001',     'SHIMANO CHILE SPA'),
  STRUCT('CSLA0001',     'SHIMANO LATIN AMERICA REPRESENTACAO COMERCI'),
  STRUCT('CSMX0001',     'SHIMANO MEXICO SA DE CV'),
  STRUCT('CSNAB001',     'SHIMANO NORTH AMERICA BICYCLE INC.'),
  -- CSPL0002: segundo codigo de Singapur, inactivo y congelado en SAP.
  STRUCT('CSPL0002',     'SHIMANO SINGAPORE')
]);
