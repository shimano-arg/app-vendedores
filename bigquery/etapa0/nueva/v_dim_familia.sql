CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_dim_familia`
AS SELECT familia, orden FROM UNNEST([
  STRUCT('REEL' AS familia, 1 AS orden), STRUCT('CAÑAS',2), STRUCT('LINEAS',3), STRUCT('FG',4), STRUCT('COMBO',5), STRUCT('SIN FAMILIA',98), STRUCT('NO PESCA / S.C.',99)
]);
