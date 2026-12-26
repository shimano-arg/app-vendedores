-- Vuelta atrás de map_cliente_vendedor. En la etapa 3 nadie la lee.
-- ANTES: prender modelo_bq_disabled o sacarla de MODELOS y desplegar; si no, modeloBqCF la vuelve a crear.
-- No guarda datos propios: se rearma desde sus fuentes.
DROP TABLE IF EXISTS `app-vendedores-shimano.shimano_model.map_cliente_vendedor`;
