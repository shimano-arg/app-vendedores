-- ============================================================
-- COBRANZAS BIKE v2 (2026-09-07)
-- ============================================================
-- Vistas nuevas + fix de vista rota para el tablero de cobranzas Bike.
-- Contexto: Desktop\BIKE DASHBOARD\INFORME_SAP_INVESTIGACION_2026-09-07.md
--
-- Requiere que el pipeline sync_sap_to_bigquery.py haya corrido con las
-- nuevas ingestas activas (Cobranzas-A/B/C: Banks + IncomingPayments +
-- Deposits). Sin eso, las 4 vistas nuevas fallan porque las tablas raw
-- no existen.
--
-- Deploy: bq query --use_legacy_sql=false < bigquery/cobranzas_bike.sql
-- ============================================================


-- ============================================================
-- NUEVA (2026-09-10): v_provincia_cliente
-- ============================================================
-- Espejo de la provincia canonica del cliente (state de sap_bp_raw normalizado
-- a UPPER + TRIM). Reemplaza la dependencia local map_provincia_cliente / GEO.txt
-- del pbix del TABLERO BIKE SAR.
--
-- Semantica:
--   - country != 'AR' excluidos (el tablero es solo Bike AR).
--   - state vacio/NULL -> provincia = NULL (NO devolvemos "SIN PROVINCIA"
--     acá; el DAX del modelo mantiene el COALESCE de 3 niveles:
--     v_provincia_cliente.provincia -> dim_Cliente[Provincia] -> "SIN PROVINCIA").
--   - UPPER(TRIM(state)) normaliza case + whitespace.
--
-- Cobertura verificada 2026-09-10: 909 de 910 clientes bike AR tienen state
-- (99.9%). Unico gap: EMPL34996999 LAUREL EZEQUIEL RODRIGO (empleado interno).
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_provincia_cliente` AS
SELECT
  card_code,
  card_name,
  country,
  CASE WHEN state IS NULL OR TRIM(state) = '' THEN NULL
       ELSE UPPER(TRIM(state)) END AS provincia
FROM `app-vendedores-shimano.shimano_app.sap_bp_raw`
WHERE country = 'AR';


-- ============================================================
-- NUEVA (2026-09-10): dim_intercompany
-- ============================================================
-- Catalogo de card_codes intercompany (filiales Shimano + Lazer + Elite Italy).
-- Fuente de verdad server-side para el flag es_intercompany. Antes usabamos
-- LIKE 'CS%' hardcoded en cada view pero:
--   - Se colaban LAZER SPORT NV (CLAZER000001) y ELITE ITALY (C55000003548)
--     que no matchean el prefix — reportado por BI 2026-09-10 con LAZER
--     inflando 14.18M en el corte bike no-intercompany.
--   - Si finanzas da de alta filial nueva con otro formato, vuelve a fallar
--     silencioso.
-- Espejo local de la dim_Intercompany del pbix. Cuando se agregue una nueva
-- filial actualizar solo aca — todas las views que hacen JOIN a esta la
-- toman automatico.
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.dim_intercompany` AS
SELECT card_code, card_name FROM UNNEST([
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


-- ============================================================
-- FIX: v_deuda_facturas_detalle (2026-09-07)
-- (Historia. La definicion vigente es la de la etapa 0, error 8: ver la nota
-- antes del CREATE. Ya no tiene es_bike, es_intercompany ni bucket_aging.)
-- ============================================================
-- Bug reportado por COWORK 2026-09-07: la vista tiene un filtro hardcodeado
-- IN ('GONZALO DE LA ROSA', 'MAURICIO GIL', 'IOANNIS PALKOUDAKIS',
-- 'SANTIAGO ESTEBAN', 'FEDERICO CASTELANELLI', 'MARTIN BOIERO') que son los
-- 6 VDE de PESCA. Resultado: devolvia solo 10 facturas de pesca (18.8M ARS)
-- cuando la deuda real de la empresa es ~1.070M ARS.
--
-- Fix:
--   1) LEFT JOIN a clientes_app (antes INNER JOIN) — no perder facturas de
--      clientes que no estan asignados a ningun vendedor en la app.
--   2) Quitar el filtro IN de vendedores.
--   3) Agregar columna es_bike (heredada de sap_invoices_raw.es_bike) para
--      poder filtrar Bike vs Pesca desde Power BI.
--   4) Agregar columna es_intercompany para excluir facturas SHIMANO INC.
--      y SHIMANO PHILIPINE (11 de las 13 con +90d son intercompany).
-- ============================================================
-- 2026-09-09 v2 (BI feedback):
--   (a) timezone AR: reemplazado CURRENT_DATE('America/Argentina/Buenos_Aires') por CURRENT_DATE('America/
--       Argentina/Buenos_Aires'). Con UTC el refresh de noche AR corria +1d.
--   (b) es_bike flag agregado (era TODO del 2026-09-07). Usa
--       sap_items_bike_raw (grupo SAP 100, ~7k items). Factura es bike si
--       CUALQUIERA de sus lines tiene item bike.
--   (c) drop bucket_aging: el modelo usa labels EN, se choca con las ES.
--       Ahora solo dias_vencido INT; bucket se arma en DAX.
-- Etapa 0, error 8 (22/12): esta sentencia es igual a bigquery/etapa0/nueva/v_deuda_facturas_detalle.sql
-- (lo exige tests/unit/etapa0-copias-alineadas.test.js). Las columnas es_bike y es_intercompany
-- de la version de septiembre ya no estan en produccion: las empresas del grupo se excluyen adentro.
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_deuda_facturas_detalle` AS
WITH tc_last AS (SELECT tasa_usd_ars FROM `app-vendedores-shimano.shimano_app.v_dim_tipo_cambio_ffill` WHERE fecha = CURRENT_DATE()) SELECT src.*,   COALESCE(vo.vendedor_key_destino, va.vendedor_key, 'SIN_ASIGNAR') AS vendedor_key,   src.card_code AS cliente_key,   tc.tasa_usd_ars AS tc_usd,   SAFE_DIVIDE(src.doc_total_ars,     tc.tasa_usd_ars) AS doc_total_usd,   SAFE_DIVIDE(src.paid_to_date_ars,  tc.tasa_usd_ars) AS paid_to_date_usd,   SAFE_DIVIDE(src.saldo_ars,         tc.tasa_usd_ars) AS saldo_usd FROM (WITH facturas_abiertas AS (
  SELECT
    inv.card_code,
    inv.card_name AS card_name_sap,
    inv.doc_entry,
    inv.doc_num,
    inv.doc_date,
    inv.doc_due_date,
    SAFE_CAST(inv.doc_total AS FLOAT64) AS doc_total_ars,
    COALESCE(SAFE_CAST(inv.paid_to_date AS FLOAT64), 0) AS paid_to_date_ars,
    SAFE_CAST(inv.doc_total AS FLOAT64) - COALESCE(SAFE_CAST(inv.paid_to_date AS FLOAT64), 0) AS saldo_ars,
    inv.sales_person_code AS sap_sales_person_code,
    inv._sync_timestamp,
    FALSE AS es_nota_credito
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw` inv
  WHERE inv.document_status = 'bost_Open'
    AND inv.cancelled = 'tNO'
    AND SAFE_CAST(inv.doc_total AS FLOAT64) - COALESCE(SAFE_CAST(inv.paid_to_date AS FLOAT64), 0) > 0.01
),
-- Etapa 0, error 8: las notas de credito abiertas restan deuda. Van como filas
-- con montos negativos y estado 'NOTA DE CREDITO' (no cuentan como vencidas).
notas_credito_abiertas AS (
  SELECT
    nc.card_code,
    nc.card_name AS card_name_sap,
    nc.doc_entry,
    nc.doc_num,
    nc.doc_date,
    nc.doc_due_date,
    -SAFE_CAST(nc.doc_total AS FLOAT64) AS doc_total_ars,
    -COALESCE(SAFE_CAST(nc.paid_to_date AS FLOAT64), 0) AS paid_to_date_ars,
    -(SAFE_CAST(nc.doc_total AS FLOAT64) - COALESCE(SAFE_CAST(nc.paid_to_date AS FLOAT64), 0)) AS saldo_ars,
    nc.sales_person_code AS sap_sales_person_code,
    nc._sync_timestamp,
    TRUE AS es_nota_credito
  FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw` nc
  WHERE nc.document_status = 'bost_Open'
    AND nc.cancelled = 'tNO'
    AND SAFE_CAST(nc.doc_total AS FLOAT64) - COALESCE(SAFE_CAST(nc.paid_to_date AS FLOAT64), 0) > 0.01
),
documentos AS (
  SELECT * FROM facturas_abiertas
  UNION ALL
  SELECT * FROM notas_credito_abiertas
),
clientes_app AS (
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(
      STRUCT(
        JSON_VALUE(data, '$.assignedVendor') AS assigned_vendor,
        JSON_VALUE(data, '$.comercio') AS comercio,
        JSON_VALUE(data, '$.fantasia') AS fantasia
      )
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS info
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
)
SELECT
  ca.info.assigned_vendor AS assigned_vendor,
  d.card_code,
  COALESCE(NULLIF(ca.info.fantasia, ''), ca.info.comercio, d.card_name_sap) AS cliente_display,
  ca.info.comercio AS cliente_titular,
  ca.info.fantasia AS cliente_fantasia,
  d.doc_num,
  d.doc_entry,
  d.doc_date,
  d.doc_due_date,
  -- 2026-09-09 v2 (BI feedback): timezone AR.
  DATE_DIFF(CURRENT_DATE('America/Argentina/Buenos_Aires'), d.doc_due_date, DAY) AS dias_vencido,
  d.doc_total_ars,
  d.paid_to_date_ars,
  ROUND(d.saldo_ars, 2) AS saldo_ars,
  CASE
    WHEN d.es_nota_credito THEN 'NOTA DE CREDITO'
    WHEN d.doc_due_date < CURRENT_DATE('America/Argentina/Buenos_Aires') THEN 'VENCIDA'
    ELSE 'AL DIA'
  END AS estado,
  d.sap_sales_person_code,
  d._sync_timestamp
FROM documentos d
-- Etapa 0, error 8: antes INNER JOIN y una lista fija de vendedores (sin PACHI
-- ni DIEGO); ahora toda la deuda abierta, menos las empresas del grupo.
LEFT JOIN clientes_app ca USING (card_code)
WHERE NOT EXISTS (
  SELECT 1 FROM `app-vendedores-shimano.shimano_app.dim_intercompany` ic
  WHERE ic.card_code = d.card_code
)) src LEFT JOIN `app-vendedores-shimano.shimano_app.vendedor_aliases` va ON va.alias = UPPER(TRIM(src.assigned_vendor)) LEFT JOIN `app-vendedores-shimano.shimano_app.vendedor_overrides` vo ON vo.alias_origen = UPPER(TRIM(src.assigned_vendor)) AND src.doc_date BETWEEN vo.fecha_desde AND vo.fecha_hasta CROSS JOIN tc_last tc;


-- ============================================================
-- NUEVA 1: dim_bancos (2026-09-07)
-- ============================================================
-- Catalogo de 86 bancos de SAP. Sirve para cruzar BankCode de PaymentChecks
-- a BankName. Top 3 bancos concentran 51% del volumen de cheques Bike 12m
-- (Santander 72, Macro 285, Galicia 7).
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.dim_bancos` AS
SELECT
  CAST(bank_code AS STRING) AS bank_code,
  bank_name,
  country_code,
  swift_no,
  iban,
  absolute_entry,
  _sync_timestamp
FROM `app-vendedores-shimano.shimano_app.sap_banks_raw`
WHERE bank_code IS NOT NULL;


-- ============================================================
-- NUEVA 2: v_pagos_recibidos (2026-09-07)
-- ============================================================
-- Cabecera de cada pago recibido (transferencia, cheque, efectivo).
-- Discovery Bike 12m: 6.684 pagos totales, de los cuales 4.494 (67%) son
-- transferencias (TransferSum>0) y 2.190 (33%) son cheques (todos ambos=0).
-- La distincion se hace via monto_por_medio:
--   TRANSFERENCIA: transfer_sum > 0
--   CHEQUE:        cash_sum=0 AND transfer_sum=0 (los cheques van en
--                  sap_payment_checks_raw asociados por doc_entry)
--   EFECTIVO:      cash_sum > 0 (raro en Bike)
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_pagos_recibidos` AS
WITH cheques_por_pago AS (
  -- v2 fix (2026-09-07 post-deploy): los pagos-cheque tienen cash_sum=0,
  -- transfer_sum=0 y bill_of_exchange_amount=0 en la cabecera. El monto
  -- real vive en PaymentChecks.check_sum. Sumamos aca para que
  -- monto_total_ars refleje el monto real independiente del medio de pago.
  SELECT
    payment_doc_entry,
    SUM(SAFE_CAST(check_sum AS FLOAT64)) AS total_cheques_ars,
    COUNT(*) AS n_cheques
  FROM `app-vendedores-shimano.shimano_app.sap_payment_checks_raw`
  GROUP BY 1
)
SELECT
  p.doc_entry,
  p.doc_num,
  p.doc_date,
  p.due_date,
  p.card_code,
  p.card_name,
  p.doc_currency,
  SAFE_CAST(p.doc_rate AS FLOAT64) AS doc_rate,
  SAFE_CAST(p.cash_sum AS FLOAT64) AS cash_sum,
  SAFE_CAST(p.transfer_sum AS FLOAT64) AS transfer_sum,
  p.transfer_date,
  p.transfer_account,
  SAFE_CAST(p.bill_of_exchange_amount AS FLOAT64) AS bill_of_exchange_amount,
  COALESCE(c.total_cheques_ars, 0) AS total_cheques_ars,
  COALESCE(c.n_cheques, 0) AS n_cheques,
  p.series,
  CAST(p.bank_code AS STRING) AS bank_code,
  p.cancelled,
  p.journal_remarks,
  p.u_estado,
  p.u_rendicion,
  p.u_detalle_transferencia,
  p.u_status_bbva,
  p.u_id_bbva,
  -- Categoria del medio de pago (util para Power BI slicer).
  CASE
    WHEN SAFE_CAST(p.transfer_sum AS FLOAT64) > 0 THEN 'TRANSFERENCIA'
    WHEN SAFE_CAST(p.cash_sum AS FLOAT64) > 0 THEN 'EFECTIVO'
    ELSE 'CHEQUE'
  END AS medio_pago,
  -- Monto total del pago: suma de todos los medios + suma de cheques asociados
  -- (fix v2: sin el JOIN a PaymentChecks, los pagos-cheque daban monto=0).
  ROUND(
    COALESCE(SAFE_CAST(p.cash_sum AS FLOAT64), 0) +
    COALESCE(SAFE_CAST(p.transfer_sum AS FLOAT64), 0) +
    COALESCE(SAFE_CAST(p.bill_of_exchange_amount AS FLOAT64), 0) +
    COALESCE(c.total_cheques_ars, 0),
    2
  ) AS monto_total_ars,
  p._sync_timestamp
FROM `app-vendedores-shimano.shimano_app.sap_incoming_payments_raw` p
LEFT JOIN cheques_por_pago c ON p.doc_entry = c.payment_doc_entry
WHERE p.cancelled = 'tNO';


-- ============================================================
-- v_cheques_recibidos v3 (2026-11-16): estado via u_estado del pago, NO por JOIN a Deposits
-- ============================================================
-- 1 fila por cheque. FK a v_pagos_recibidos por payment_doc_entry.
--
-- Historia:
--   v1 (2026-09-07): JOIN a sap_deposit_checks_raw por check_abs_entry = check_key.
--                    0 matches -- rangos disjuntos. Eran dos IDs internos distintos.
--   v2 (2026-09-07): fallback a check_number + bank + branch. 29/2259 (1.3%) y 0/3 fisicos.
--                    Reportado 2026-11-16 por Mariano: TIBETAN 4667 marcado
--                    VENCIDO_SIN_DEPOSITAR cuando en SAP figura Depositado=Yes.
--   v3 (2026-11-16): fix via Service Layer diagnostic (PR #1355 run 44123376069 + PR #1356
--                    run 44124625517). Artifact sl-schema-dump + informe en
--                    Desktop\RESPUESTAS\CHEQUES_VENCIDO_SIN_DEPOSITAR_2026-11-16.
--
-- Hallazgos del diagnostico SL:
--   - /Deposits/CheckLines expone 12 fields; ninguno linkea al PaymentCheck (RCT1).
--     CheckKey == Deposit.AbsEntry (ID del header del deposit, no FK al cheque recibido).
--   - sap_deposit_checks_raw tiene 293 cheques historicos pre-sync (check_date
--     2024-06-18 .. 2025-02-10). Son huerfanos: no linkean con PaymentChecks actuales.
--   - Los 3 cheques fisicos actuales (TIBETAN C30693701755, IRIBARREN C20102551436,
--     PODWIAZNY C20256418674) NO existen en sap_deposit_checks_raw por ningun criterio
--     (customer, check_number, check_amount).
--   - En este tenant SAP B1 liquida cheques fisicos directo via IncomingPayment +
--     U_Estado='COBRADO' (UDF), SIN pasar por modulo Deposits. El "Depositado=Yes"
--     de la pantalla "Saldo de cheque" se resuelve desde ese flag.
--   - sap_incoming_payments_raw.u_estado cubre 100% de los cheques sincronizados:
--     2258 COBRADO + 1 RECHAZADO + 0 NULL. Ya lo captura el sync Python (sin cambios).
--
-- Nueva logica estado_cheque (v3):
--   ECHEQ:
--     RECHAZADO                 u_estado='RECHAZADO' (bucket nuevo, mas honesto que ACREDITADO).
--     ACREDITADO                due_date <= hoy (95%+ del volumen).
--     PENDIENTE_ACREDITACION    due_date >  hoy.
--   FISICO:
--     DEPOSITADO                u_estado='COBRADO' (incluye los 3 fisicos actuales).
--     RECHAZADO                 u_estado='RECHAZADO'.
--     VENCIDO_SIN_DEPOSITAR     due_date < hoy sin COBRADO (red de seguridad: hoy 0
--                               cheques caen aca, pero queda por si en el futuro aparece
--                               un fisico con u_estado null/pendiente).
--     EN_CARTERA                due_date >= hoy sin COBRADO.
--
-- Columnas deposit_abs_entry / deposit_date: se preservan por compat con medidas DAX del
-- TABLERO SAR (si las usa). Resuelven a NULL para los cheques actuales porque el JOIN a
-- sap_deposit_checks_raw quedo removido (universo disjunto; no se puede matchear).
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_cheques_recibidos` AS
SELECT
  ch.payment_doc_entry,
  ch.payment_doc_date,
  ch.payment_card_code,
  ch.line_num,
  ch.check_number,
  ch.check_abs_entry,
  ch.due_date,
  SAFE_CAST(ch.check_sum AS FLOAT64) AS check_sum,
  ch.currency,
  CAST(ch.bank_code AS STRING) AS bank_code,
  ch.branch,
  ch.accountt_num,
  ch.check_account,
  ch.country_code,
  ch.e_check,
  ch.trnsfrable,
  ch.manual_check,
  ch.endorse,
  ch.originally_issued_by,
  ch.fiscal_id,
  ch._sync_timestamp,
  -- u_estado del pago entrante (fuente de verdad del "Depositado=Yes" en este tenant).
  p.u_estado,
  -- Columnas historicas preservadas por compat con Power BI (siempre NULL en v3 para
  -- cheques del sync actual; queda por si alguna medida DAX las referencia).
  CAST(NULL AS INT64) AS deposit_abs_entry,
  CAST(NULL AS DATE)  AS deposit_date,
  -- Estado del cheque v3: basado en e_check + u_estado + due_date.
  CASE
    WHEN ch.e_check = 'tYES' AND p.u_estado = 'RECHAZADO' THEN 'RECHAZADO'
    WHEN ch.e_check = 'tYES' AND ch.due_date <= CURRENT_DATE('America/Argentina/Buenos_Aires') THEN 'ACREDITADO'
    WHEN ch.e_check = 'tYES' AND ch.due_date >  CURRENT_DATE('America/Argentina/Buenos_Aires') THEN 'PENDIENTE_ACREDITACION'
    WHEN ch.e_check = 'tNO'  AND p.u_estado = 'COBRADO'   THEN 'DEPOSITADO'
    WHEN ch.e_check = 'tNO'  AND p.u_estado = 'RECHAZADO' THEN 'RECHAZADO'
    WHEN ch.e_check = 'tNO'  AND ch.due_date <  CURRENT_DATE('America/Argentina/Buenos_Aires') THEN 'VENCIDO_SIN_DEPOSITAR'
    ELSE 'EN_CARTERA'
  END AS estado_cheque,
  -- Dias hasta el vencimiento (negativo = ya vencio / acreditado).
  DATE_DIFF(ch.due_date, CURRENT_DATE('America/Argentina/Buenos_Aires'), DAY) AS dias_hasta_vencimiento,
  -- Categoria echeq vs fisico (flag primario segun discovery).
  CASE WHEN ch.e_check = 'tYES' THEN 'ECHEQ' ELSE 'FISICO' END AS tipo_cheque,
  -- Bucket vencimiento para timeline (aplica a echeqs pendientes y fisicos en cartera).
  CASE
    WHEN ch.due_date < CURRENT_DATE('America/Argentina/Buenos_Aires') THEN '0. Ya vencio/acreditado'
    WHEN DATE_DIFF(ch.due_date, CURRENT_DATE('America/Argentina/Buenos_Aires'), DAY) <= 7 THEN '1. Vence esta semana'
    -- FIX 2026-09-09 (Mariano): label decia "Vence 15-30d" pero el CASE hace
    -- fallback desde bucket 1 (<=7d), asi que agarra dias 8-30. Correcto es "8-30d".
    WHEN DATE_DIFF(ch.due_date, CURRENT_DATE('America/Argentina/Buenos_Aires'), DAY) <= 30 THEN '2. Vence 8-30d'
    WHEN DATE_DIFF(ch.due_date, CURRENT_DATE('America/Argentina/Buenos_Aires'), DAY) <= 60 THEN '3. Vence 31-60d'
    WHEN DATE_DIFF(ch.due_date, CURRENT_DATE('America/Argentina/Buenos_Aires'), DAY) <= 90 THEN '4. Vence 61-90d'
    ELSE '5. Vence +90d'
  END AS bucket_vencimiento
FROM `app-vendedores-shimano.shimano_app.sap_payment_checks_raw` ch
LEFT JOIN `app-vendedores-shimano.shimano_app.sap_incoming_payments_raw` p
  ON p.doc_entry = ch.payment_doc_entry;


-- ============================================================
-- NUEVA 4: v_depositos (2026-09-07)
-- ============================================================
-- Cabecera de deposit. Discovery Bike 12m: 267 deposits, mayormente
-- DepositType='dtChecks' (los echeqs NO usan Deposits — se acreditan
-- directo a la cuenta bancaria via BBVA/MAV/MEP).
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_depositos` AS
SELECT
  d.abs_entry,
  d.deposit_number,
  d.deposit_type,
  d.deposit_date,
  d.deposit_currency,
  d.deposit_account,
  d.deposit_account_type,
  d.depositor_name,
  d.bank AS bank_code_deposito,
  d.bank_account_num,
  d.bank_branch,
  SAFE_CAST(d.total_lc AS FLOAT64) AS total_lc,
  SAFE_CAST(d.total_fc AS FLOAT64) AS total_fc,
  SAFE_CAST(d.doc_rate AS FLOAT64) AS doc_rate,
  d.series,
  d.journal_remarks,
  d.check_deposit_type,
  d._sync_timestamp,
  -- Contadores de cheques del deposit (agregado desde deposit_checks).
  (
    SELECT COUNT(*)
    FROM `app-vendedores-shimano.shimano_app.sap_deposit_checks_raw` dc
    WHERE dc.deposit_abs_entry = d.abs_entry
  ) AS n_cheques,
  (
    SELECT SUM(SAFE_CAST(dc.check_amount AS FLOAT64))
    FROM `app-vendedores-shimano.shimano_app.sap_deposit_checks_raw` dc
    WHERE dc.deposit_abs_entry = d.abs_entry
  ) AS total_cheques_ars
FROM `app-vendedores-shimano.shimano_app.sap_deposits_raw` d;


-- ============================================================
-- Validaciones esperadas post-deploy (correr manualmente en BQ Console)
-- ============================================================
-- SELECT COUNT(*), SUM(saldo_ars) FROM v_deuda_facturas_detalle WHERE NOT es_intercompany;
--   -> ~65 facturas, ~179M ARS (bike + pesca real)
--
-- SELECT COUNT(*) FROM dim_bancos;
--   -> 86
--
-- SELECT COUNT(*), SUM(monto_total_ars) FROM v_pagos_recibidos WHERE doc_date >= DATE_SUB(CURRENT_DATE('America/Argentina/Buenos_Aires'), INTERVAL 12 MONTH);
--   -> ~6.684 pagos, monto total esperado ~ordenes de billones
--
-- SELECT tipo_cheque, COUNT(*) FROM v_cheques_recibidos WHERE payment_doc_date >= DATE_SUB(CURRENT_DATE('America/Argentina/Buenos_Aires'), INTERVAL 12 MONTH) GROUP BY 1;
--   -> ECHEQ: ~1774, FISICO: ~3 (99.83% echeq)
--
-- SELECT estado_cheque, COUNT(*), SUM(check_sum) FROM v_cheques_recibidos GROUP BY 1;
--   -> DEPOSITADO chico, EN_CARTERA/VENCIDO grande (los echeqs no aparecen depositados)
