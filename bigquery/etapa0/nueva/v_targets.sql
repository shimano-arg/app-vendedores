CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_targets` AS
SELECT src.*,   COALESCE(va.vendedor_key, 'SIN_ASIGNAR') AS vendedor_key,   tc.tasa_usd_ars AS tc_usd,   SAFE_DIVIDE(src.target_ars,          tc.tasa_usd_ars) AS target_usd,   SAFE_DIVIDE(src.target_reel_ars,     tc.tasa_usd_ars) AS target_reel_usd,   SAFE_DIVIDE(src.target_canas_ars,    tc.tasa_usd_ars) AS target_canas_usd,   SAFE_DIVIDE(src.target_lineas_ars,   tc.tasa_usd_ars) AS target_lineas_usd FROM (SELECT
  -- Mapeo canonico app -> SAP. Si SAP asigna otros SlpCodes al crear
  -- los usuarios en PROD, actualizar este CASE (unica fuente de verdad
  -- del mapeo).
  CASE UPPER(seller_id)
    WHEN 'GONZALO DE LA ROSA'    THEN 50
    WHEN 'MAURICIO GIL'          THEN 51
    WHEN 'IOANNIS PALKOUDAKIS'   THEN 52
    WHEN 'SANTIAGO ESTEBAN'      THEN 53
    WHEN 'FEDERICO CASTELANELLI' THEN 54
    WHEN 'MARTIN BOIERO'         THEN 55
    WHEN 'PACHI'                 THEN 99
    WHEN 'JONATHAN'              THEN 98
  END                                                     AS slp_code,
  CASE UPPER(seller_id)
    WHEN 'GONZALO DE LA ROSA'    THEN 'Gonzalo de la Rosa'
    WHEN 'MAURICIO GIL'          THEN 'Mauricio Gil'
    WHEN 'IOANNIS PALKOUDAKIS'   THEN 'Ioannis Palkoudakis'
    WHEN 'SANTIAGO ESTEBAN'      THEN 'Santiago Esteban'
    WHEN 'FEDERICO CASTELANELLI' THEN 'Federico Castelanelli'
    WHEN 'MARTIN BOIERO'         THEN 'Martin Boiero'
    WHEN 'PACHI'                 THEN 'Pachi'
    WHEN 'JONATHAN'              THEN 'Jonathan'
  END                                                     AS vendedor,
  year                                                    AS anio,
  month + 1                                               AS mes,   -- 0-11 -> 1-12
  target_ars,
  -- v310+: desglose por familia. Docs viejos pre-v310 tienen null en
  -- estas 3 (targetByFamily no existia). Consumidores en PBI:
  --   * Card "Target Reel del mes" = SUM(target_reel_ars)
  --   * Cumplimiento por familia = SUM(reel_facturado) / SUM(target_reel_ars)
  target_reel_ars,
  target_canas_ars,
  target_lineas_ars,
  -- v1152 (2026-10-06): target de visitas mensuales por VDE. Cantidad entera,
  -- independiente del target ARS. Alimenta tarjetas "Visitas objetivo" + ratios
  -- "Visitas realizadas / target_visitas" en PowerBI. Docs pre-v1131 tienen null.
  target_visitas,
  _sync_timestamp
FROM `app-vendedores-shimano.shimano_app.targets_raw`
WHERE UPPER(seller_id) IN (
  -- 2026-09-09: agregado PACHI (nuevo distribuidor). MARTIN BOIERO se mantiene
  -- para facturas/targets historicos (no borrarlo hasta que se sanee la
  -- serie temporal en Power BI).
  -- 2026-11-04: PACHI re-agregado con slp_code=99 sintetico (no tiene SAP).
  -- Match contra Vendedores[SlpCode]=99 del modelo PBI. Destraba targets
  -- Oct $65,1M + Nov $100,75M que no bajaban por falta de slp_code.
  -- 2026-12-22: agregado JONATHAN con slp_code=98 sintetico, mismo criterio que
  -- PACHI: todavia no tiene codigo propio en SAP. Reemplazarlo cuando lo tenga.
  'GONZALO DE LA ROSA','MAURICIO GIL','IOANNIS PALKOUDAKIS',
  'SANTIAGO ESTEBAN','FEDERICO CASTELANELLI','MARTIN BOIERO','PACHI',
  'JONATHAN'
)
  AND target_ars > 0) src LEFT JOIN `app-vendedores-shimano.shimano_app.vendedor_aliases` va ON va.alias = UPPER(TRIM(src.vendedor)) LEFT JOIN `app-vendedores-shimano.shimano_app.v_dim_tipo_cambio_ffill` tc ON tc.fecha = LAST_DAY(DATE(src.anio, src.mes, 1));
