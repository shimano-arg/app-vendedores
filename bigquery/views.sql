-- ============================================================
-- BigQuery Views curadas para Power BI
-- ============================================================
-- Fase 2 del pipeline Power BI. Estas vistas aplanan el JSON crudo
-- de las tablas *_raw_latest (Firebase Extension) y arman datasets
-- limpios listos para consumir desde Power BI Desktop.
--
-- Filosofia:
--   - Las tablas raw se mantienen intactas (audit trail + fuente de
--     verdad). Cualquier bug de vista se arregla aca sin re-syncear.
--   - Los nombres de columnas se re-mapean a snake_case latino que le
--     resulta natural al usuario final (cliente_nombre en vez de
--     clientName). Power BI hereda esos nombres.
--   - SAFE_CAST en todos los conversions para que un dato malformado
--     no rompa toda la vista - sale como NULL y sigue.
--
-- Convencion de naming:
--   v_pedidos_header       1 fila por pedido (nivel cabecera)
--   v_pedidos_lines        1 fila por linea de pedido (explota lines[])
--   v_visitas              1 fila por visita
--   v_facturas_sap         1 fila por factura + LEFT JOIN con BP
--
-- Ejecutar en BigQuery Console:
--   1. Abrir https://console.cloud.google.com/bigquery?project=app-vendedores-shimano
--   2. Click en "Redactar consulta nueva"
--   3. Pegar UN bloque CREATE OR REPLACE VIEW por vez, Ejecutar
--   4. Verificar que aparece bajo shimano_app > "Vistas" con tick verde
--
-- Todas las views usan CREATE OR REPLACE VIEW, o sea que se pueden
-- correr de nuevo con cambios sin dropear/recrear.
-- ============================================================


-- ============================================================
-- View 1: v_pedidos_header
-- ============================================================
-- 1 fila por pedido con la data del header (cliente, mes, forma de pago,
-- forma de entrega, subtotales). Excluye DELETEs (la view _raw_latest
-- ya los filtra pero dejamos el WHERE por defensa).
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_pedidos_header` AS
SELECT
  document_id                                                         AS pedido_id,
  JSON_VALUE(data, '$.stage')                                         AS stage,
  JSON_VALUE(data, '$.key')                                           AS pedido_key,
  JSON_VALUE(data, '$.tipo')                                          AS tipo_cliente,
  JSON_VALUE(data, '$.province')                                      AS provincia,
  JSON_VALUE(data, '$.locName')                                       AS localidad,
  JSON_VALUE(data, '$.clientName')                                    AS cliente_nombre,
  JSON_VALUE(data, '$.ownerUid')                                      AS owner_uid,
  JSON_VALUE(data, '$.ownerEmail')                                    AS owner_email,
  JSON_VALUE(data, '$.createdByUid')                                  AS created_by_uid,
  JSON_VALUE(data, '$.createdByEmail')                                AS created_by_email,
  JSON_VALUE(data, '$.createdByDisplayName')                          AS created_by_display_name,
  SAFE_CAST(JSON_VALUE(data, '$.onBehalfOf') AS BOOL)                 AS on_behalf_of,
  JSON_VALUE(data, '$.month')                                         AS mes_label,
  SAFE_CAST(JSON_VALUE(data, '$.monthIdx') AS INT64)                  AS mes_idx,
  SAFE_CAST(JSON_VALUE(data, '$.year') AS INT64)                      AS anio,
  SAFE_CAST(JSON_VALUE(data, '$.confirmedAt') AS TIMESTAMP)           AS confirmed_at,
  JSON_VALUE(data, '$.condicionPago')                                 AS condicion_pago,
  JSON_VALUE(data, '$.formaEntrega.tipo')                             AS forma_entrega_tipo,
  JSON_VALUE(data, '$.formaEntrega.transpNombre')                     AS transp_nombre,
  JSON_VALUE(data, '$.formaEntrega.transpDireccion')                  AS transp_direccion,
  JSON_VALUE(data, '$.formaEntrega.clienteDireccion')                 AS cliente_direccion_transp,
  JSON_VALUE(data, '$.formaEntrega.sucursalDireccion')                AS sucursal_direccion,
  SAFE_CAST(JSON_VALUE(data, '$.subtotalArs') AS FLOAT64)             AS subtotal_ars,
  SAFE_CAST(JSON_VALUE(data, '$.netAmountArs') AS FLOAT64)            AS net_amount_ars,
  SAFE_CAST(JSON_VALUE(data, '$.discountPct') AS FLOAT64)             AS discount_pct,
  SAFE_CAST(JSON_VALUE(data, '$.hasSkusToReview') AS BOOL)            AS has_skus_to_review,
  SAFE_CAST(JSON_VALUE(data, '$.skusToReviewCount') AS INT64)         AS skus_to_review_count,
  timestamp                                                           AS last_operation_at,
  operation                                                           AS last_operation
FROM `app-vendedores-shimano.shimano_app.pedidos_raw_raw_latest`
WHERE operation <> 'DELETE';


-- ============================================================
-- View 2: v_pedidos_lines
-- ============================================================
-- Explota el array `lines` del pedido a filas separadas. UNA FILA POR
-- LINEA (o sea, 1 pedido con 10 SKUs = 10 filas aca). Incluye contexto
-- del pedido para que Power BI pueda queryear top SKUs por vendedor,
-- por zona, etc. sin joinear con v_pedidos_header.
--
-- El campo needs_review permite filtrar los SKUs "REVISAR EN SAP"
-- (los que se cargaron por Excel sin match en el catalogo).
-- ============================================================
-- v764 (2026-09-01): extendida para exponer state, qty_open, qty_invoiced,
-- qty_cancelled, qty (la original se llamaba solo `cantidad`). Necesarios para
-- v_backorder_app (ver bigquery/backorder_app.sql) y para el tablero SAR post
-- migracion backorder SAP -> APP.
--
-- BACKWARDS COMPAT: `cantidad` se preserva como alias de qty para no romper
-- reportes existentes. Nuevas queries deben usar qty + los tracking fields.
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_pedidos_lines` AS
SELECT
  p.document_id                                                       AS pedido_id,
  line_idx,
  JSON_VALUE(line_json, '$.code')                                     AS sku,
  JSON_VALUE(line_json, '$.desc')                                     AS descripcion,
  JSON_VALUE(line_json, '$.cat')                                      AS categoria,
  JSON_VALUE(line_json, '$.fam')                                      AS familia,
  JSON_VALUE(line_json, '$.sub')                                      AS subfamilia,
  -- Cantidad original pedida (backwards compat: `cantidad` = `qty`)
  SAFE_CAST(JSON_VALUE(line_json, '$.qty') AS FLOAT64)                AS cantidad,
  SAFE_CAST(JSON_VALUE(line_json, '$.qty') AS FLOAT64)                AS qty,
  -- v764: tracking granular por linea (open/invoiced/cancelled)
  SAFE_CAST(JSON_VALUE(line_json, '$.qtyOpen') AS FLOAT64)            AS qty_open,
  SAFE_CAST(JSON_VALUE(line_json, '$.qtyInvoiced') AS FLOAT64)        AS qty_invoiced,
  SAFE_CAST(JSON_VALUE(line_json, '$.qtyCancelled') AS FLOAT64)       AS qty_cancelled,
  -- v764: state a nivel LINEA (BO/ASIG/confirmed/cancelled/recycled/invoiced).
  -- OJO: `stage` es a nivel PEDIDO (pending/confirmed/invoiced/closed) — distinto.
  JSON_VALUE(line_json, '$.state')                                    AS state,
  SAFE_CAST(JSON_VALUE(line_json, '$.precio') AS FLOAT64)             AS precio_unitario,
  SAFE_CAST(JSON_VALUE(line_json, '$.priceAtCreation') AS FLOAT64)    AS price_at_creation,
  SAFE_CAST(JSON_VALUE(line_json, '$.qty') AS FLOAT64)
    * SAFE_CAST(JSON_VALUE(line_json, '$.precio') AS FLOAT64)         AS subtotal_linea,
  COALESCE(SAFE_CAST(JSON_VALUE(line_json, '$.needsReview') AS BOOL), FALSE) AS needs_review,
  -- Contexto del pedido (denormalizado para queries rapidos)
  JSON_VALUE(p.data, '$.stage')                                       AS stage,
  JSON_VALUE(p.data, '$.tipo')                                        AS tipo_cliente,
  JSON_VALUE(p.data, '$.province')                                    AS provincia,
  JSON_VALUE(p.data, '$.locName')                                     AS localidad,
  JSON_VALUE(p.data, '$.clientName')                                  AS cliente_nombre,
  JSON_VALUE(p.data, '$.clientCardCode')                              AS cliente_code,
  JSON_VALUE(p.data, '$.ownerUid')                                    AS owner_uid,
  JSON_VALUE(p.data, '$.ownerEmail')                                  AS owner_email,
  JSON_VALUE(p.data, '$.ownerVendor')                                 AS vendor,
  JSON_VALUE(p.data, '$.month')                                       AS mes_label,
  SAFE_CAST(JSON_VALUE(p.data, '$.monthIdx') AS INT64)                AS mes_idx,
  SAFE_CAST(JSON_VALUE(p.data, '$.year') AS INT64)                    AS anio,
  SAFE_CAST(JSON_VALUE(p.data, '$.confirmedAt') AS TIMESTAMP)         AS confirmed_at,
  JSON_VALUE(p.data, '$.condicionPago')                               AS condicion_pago,
  -- v764: closedAt para poder filtrar pedidos abiertos en un pass
  JSON_VALUE(p.data, '$.closedAt')                                    AS closed_at_str
FROM `app-vendedores-shimano.shimano_app.pedidos_raw_raw_latest` p,
UNNEST(JSON_EXTRACT_ARRAY(p.data, '$.lines')) AS line_json WITH OFFSET AS line_idx
WHERE p.operation <> 'DELETE';


-- ============================================================
-- View 3: v_visitas
-- ============================================================
-- 1 fila por visita con todos los campos del formulario aplanados.
-- Los VDIs actuando "en nombre de" un VDE quedan reflejados en las
-- columnas owner_* (VDE) y created_by_* (VDI).
--
-- fecha_visita se parsea desde el string ISO. Si el formato es raro,
-- SAFE.PARSE_DATE devuelve NULL en vez de romper.
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_visitas` AS
SELECT
  document_id                                                         AS visita_id,
  JSON_VALUE(data, '$.vendor')                                        AS vendedor,
  JSON_VALUE(data, '$.ownerUid')                                      AS owner_uid,
  JSON_VALUE(data, '$.ownerEmail')                                    AS owner_email,
  JSON_VALUE(data, '$.createdByUid')                                  AS created_by_uid,
  JSON_VALUE(data, '$.createdByEmail')                                AS created_by_email,
  SAFE_CAST(JSON_VALUE(data, '$.onBehalfOf') AS BOOL)                 AS on_behalf_of,
  -- IMPORTANTE: visits guarda estos campos con nombres en español
  -- (a diferencia de pedidos que usa province/locName). Confirmado
  -- 2026-07-08 mirando submitVisita en index.html linea ~24155.
  JSON_VALUE(data, '$.provincia')                                     AS provincia,
  JSON_VALUE(data, '$.localidad')                                     AS localidad,
  JSON_VALUE(data, '$.tienda')                                        AS tienda,
  JSON_VALUE(data, '$.tipo')                                          AS tipo_cliente,
  JSON_VALUE(data, '$.local')                                         AS local_tipo,
  JSON_VALUE(data, '$.tamano')                                        AS tamano,
  JSON_VALUE(data, '$.fidelidad')                                     AS fidelidad,
  JSON_VALUE(data, '$.especializacion')                               AS especializacion,
  JSON_VALUE(data, '$.canalCompra')                                   AS canal_compra,
  SAFE_CAST(JSON_VALUE(data, '$.relevancia') AS FLOAT64)              AS relevancia,
  JSON_VALUE(data, '$.pop')                                           AS pop,
  JSON_VALUE(data, '$.necesidadPuntual')                              AS necesidad_puntual,
  JSON_VALUE(data, '$.oportunidad')                                   AS oportunidad,
  JSON_VALUE(data, '$.masVendido')                                    AS mas_vendido,
  JSON_VALUE(data, '$.masPreguntan')                                  AS mas_preguntan,
  JSON_VALUE(data, '$.ayudaTienda')                                   AS ayuda_tienda,
  JSON_VALUE(data, '$.tipoVenta')                                     AS tipo_venta,
  JSON_VALUE(data, '$.competencia')                                   AS competencia,
  JSON_VALUE(data, '$.categoriaCliente')                              AS categoria_cliente,
  -- fecha_visita: SAP guarda ISO date. SAFE.PARSE_DATE devuelve NULL si el formato no matchea.
  COALESCE(
    SAFE.PARSE_DATE('%Y-%m-%d', SUBSTR(JSON_VALUE(data, '$.fecha'), 1, 10)),
    SAFE_CAST(JSON_VALUE(data, '$.fecha') AS DATE)
  )                                                                   AS fecha_visita,
  JSON_VALUE(data, '$.fotoEspacio')                                   AS foto_espacio_url,
  JSON_VALUE(data, '$.fotoFrente')                                    AS foto_frente_url,
  -- v311+ (2026-07-23): distincion visita fisica vs contacto no presencial.
  -- El campo `interactionType` se agrego en v305 de la app. Docs pre-v305
  -- (~19 de 32 totales al 2026-07-22) no lo tienen -> se cuentan como
  -- 'visita' (COALESCE). En PBI usar:
  --   * `interaction_type` para agrupar / colorear (2 valores: visita/contacto)
  --   * `es_contacto` (BOOL) para filtros rapidos y medidas condicionales
  --      Ej DAX:  Visitas = CALCULATE(COUNTROWS(v_visitas), NOT [es_contacto])
  --              Contactos = CALCULATE(COUNTROWS(v_visitas), [es_contacto])
  COALESCE(JSON_VALUE(data, '$.interactionType'), 'visita')           AS interaction_type,
  -- COALESCE explicito con FALSE: si interactionType es NULL, el comparativo
  -- devuelve NULL (no FALSE) y COUNTIF(NOT es_contacto) no cuenta esos rows.
  COALESCE(JSON_VALUE(data, '$.interactionType') = 'contacto', FALSE) AS es_contacto,
  -- v313+ (2026-07-23): forma de contacto para interactionType='contacto'.
  -- Valores canonicos: LLAMADA TELEFONICA / MENSAJE DE WHATSAPP / MENSAJE SMS.
  -- En modo visita queda NULL (no aplica). Uso PBI: desglose "Contactos por
  -- canal" y comparar performance de WhatsApp vs telefono vs SMS.
  JSON_VALUE(data, '$.formaContacto')                                 AS forma_contacto,
  timestamp                                                           AS last_operation_at,
  operation                                                           AS last_operation
FROM `app-vendedores-shimano.shimano_app.visits_raw_raw_latest`
WHERE operation <> 'DELETE';


-- ============================================================
-- View 4: v_facturas_sap
-- 2026-09-09 (Mariano): agregado dias_vencido server-side.
-- Antes Power BI calculaba aging con DAX+TODAY() que se congela por refresh.
-- 2026-09-09 v2 (BI feedback): (a) drop bucket_aging con etiquetas ES —
-- el tablero usa etiquetas EN ("1. Current", "2. Overdue 1-30d", ...); ahora
-- solo expone dias_vencido INT y el bucket se arma en DAX; (b) timezone AR
-- porque el refresh corre de noche hora AR y con UTC quedaba +1 dia
-- (aging adelantado); (c) agrego es_intercompany + es_bike flags para que
-- el modelo pueda filtrar bike-only sin intercompany desde su lado.
-- ============================================================
-- Facturas SAP + LEFT JOIN con Business Partners para tener nombre
-- de cliente + tipo + moneda BP + ciudad al lado, sin que Power BI
-- tenga que hacer el join.
--
-- Si la factura tiene CardCode que no matchea con ningun BP en
-- sap_bp_raw (raro pero posible en Leads que aun no son Customer),
-- los campos bp_* quedan NULL - la factura sigue apareciendo.
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_facturas_sap` AS
WITH bike_items AS (
  -- 2026-09-09 v2: universo de item_codes bike (grupo SAP 100, ~7k items).
  SELECT DISTINCT item_code
  FROM `app-vendedores-shimano.shimano_app.sap_items_bike_raw`
),
-- 2026-09-09 v4 (BI feedback): es_bike es del CLIENTE, no de la factura.
-- Cliente es bike si CUALQUIERA de sus facturas historicas tuvo al menos
-- una linea con item bike. Congruente con la medida "Es Bike" del modelo
-- Power BI. Marcar por factura (v2/v3) daba 200M vs los 89M que espera
-- el tablero — dos definiciones de negocio distintas.
clientes_bike AS (
  SELECT DISTINCT inv.card_code
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw` inv,
       UNNEST(JSON_EXTRACT_ARRAY(inv.lines_json, '$')) AS line_json
  INNER JOIN bike_items bi
    ON JSON_VALUE(line_json, '$.ItemCode') = bi.item_code
  WHERE inv.card_code IS NOT NULL
),
cliente_app AS (
  -- v311+ (2026-07-22): traer el assignedVendor de la app desde
  -- client_applications. Solucion al problema del SlpCode SAP inconsistente:
  -- SAP tiene facturas cargadas con SlpCode incorrectos (49=Mariano admin,
  -- 54=Federico cuando el cliente es de Martin, etc). El assignedVendor
  -- de la app es la fuente de verdad del negocio. Filtrar por este campo
  -- en PBI muestra las facturas del vendedor real, no del que qued
  -- registrado en la carga SAP.
  -- 2026-09-11: agregado coverage_by + coverage_trial_end_date para el
  -- trial de PACHI (3 meses hasta 2026-12-11). Diego confirmo que Pachi no
  -- es empleado; SAP factura como SANTI (assigned_vendor_app='SANTIAGO
  -- ESTEBAN') pero coverageBy='PACHI' permite reporting operativo separado.
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(
      JSON_VALUE(data, '$.assignedVendor')
      IGNORE NULLS
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS assigned_vendor_app,
    ARRAY_AGG(
      JSON_VALUE(data, '$.coverageBy')
      IGNORE NULLS
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS coverage_by,
    ARRAY_AGG(
      JSON_VALUE(data, '$.coverageTrialEndDate')
      IGNORE NULLS
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS coverage_trial_end_date
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
),
-- v367+ (2026-07-30): UNION ALL con Credit Notes para que las NCs resten
-- automaticamente del Remitido/Facturado/Deuda en Power BI. Sin este UNION,
-- las NCs quedan invisibles y el reporte sobreestima ventas. sign=-1 en CNs
-- negando doc_total/paid_to_date/total_discount asegura que cualquier
-- SUM(doc_total) en PBI ya venga con las devoluciones aplicadas.
invoices_and_cns AS (
  SELECT *, 1 AS sign, 'INVOICE' AS doc_kind
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw`
  UNION ALL
  SELECT *, -1 AS sign, 'CREDIT_NOTE' AS doc_kind
  FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw`
),
-- v1073 (2026-09-25): fecha_contable — atribuir NC al mes de la FACTURA
-- ORIGINAL que reversa, no a la fecha de emision de la NC. Sin esto, una
-- NC del 22/09 contra una factura del 21/08 restaba en septiembre y no
-- neteaba contra agosto. Ejemplo: MALALCO FLY SHOP INVOICE 18689
-- (2026-08-21, +68 u, +$4.016.138) + CREDIT_NOTE 1905 (2026-09-22, -68 u,
-- -$4.016.138): con fecha_contable ambos caen en agosto 2026 → neto $0
-- correcto.
-- Vinculo SAP: cada linea de NC tiene BaseType=13 (OINV) + BaseEntry
-- apuntando al OINV.DocEntry de la factura original. Un doc de NC puede
-- referenciar 1..N facturas por sus lineas — usamos MIN(doc_date) por si
-- hay multiples (comportamiento razonable: atribuir al mes de la primera
-- factura reversa).
-- Si la NC no tiene BaseType=13 valido (ej: NC directa sin factura base),
-- se marca con nc_sin_base=TRUE mas abajo y fecha_contable cae al doc_date
-- de la NC como fallback.
nc_base_dates AS (
  SELECT
    nc.doc_entry AS nc_doc_entry,
    MIN(base_inv.doc_date) AS factura_base_doc_date
  FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw` nc,
       UNNEST(JSON_EXTRACT_ARRAY(nc.lines_json)) AS nc_line
  JOIN `app-vendedores-shimano.shimano_app.sap_invoices_raw` base_inv
    ON base_inv.doc_entry = SAFE_CAST(JSON_VALUE(nc_line, '$.BaseEntry') AS INT64)
    AND SAFE_CAST(JSON_VALUE(nc_line, '$.BaseType') AS INT64) = 13
  GROUP BY nc.doc_entry
)
SELECT
  inv.doc_type,
  inv.doc_kind,                                                       -- v367+: 'INVOICE' | 'CREDIT_NOTE'
  inv.doc_entry,
  inv.doc_num,
  inv.doc_date,
  -- v1073 (2026-09-25): fecha_contable / mes_contable / anio_contable
  -- + nc_sin_base. Ver comentario del CTE nc_base_dates arriba.
  -- DATETIME() wrap para evitar el bug de Storage Read API con DATE puro.
  DATETIME(
    CASE
      WHEN inv.doc_kind = 'CREDIT_NOTE' AND ncb.factura_base_doc_date IS NOT NULL
        THEN ncb.factura_base_doc_date
      ELSE inv.doc_date
    END
  )                                                                   AS fecha_contable,
  EXTRACT(YEAR FROM
    CASE
      WHEN inv.doc_kind = 'CREDIT_NOTE' AND ncb.factura_base_doc_date IS NOT NULL
        THEN ncb.factura_base_doc_date
      ELSE inv.doc_date
    END
  )                                                                   AS anio_contable,
  EXTRACT(MONTH FROM
    CASE
      WHEN inv.doc_kind = 'CREDIT_NOTE' AND ncb.factura_base_doc_date IS NOT NULL
        THEN ncb.factura_base_doc_date
      ELSE inv.doc_date
    END
  )                                                                   AS mes_contable,
  (inv.doc_kind = 'CREDIT_NOTE' AND ncb.factura_base_doc_date IS NULL) AS nc_sin_base,
  inv.doc_due_date,
  inv.document_status,
  inv.cancelled,
  inv.card_code,
  inv.card_name                                                       AS card_name_invoice,
  bp.card_name                                                        AS card_name_bp,
  bp.card_type                                                        AS card_type_bp,
  bp.currency                                                         AS bp_currency,
  bp.group_code                                                       AS bp_group_code,
  bp.city                                                             AS bp_city,
  bp.country                                                          AS bp_country,
  bp.email                                                            AS bp_email,
  bp.phone1                                                           AS bp_phone1,
  bp.pay_terms_group_code                                             AS bp_pay_terms_group_code,
  bp.sales_person_code                                                AS bp_sales_person_code,
  bp.valid                                                            AS bp_valid,
  bp.frozen                                                           AS bp_frozen,
  inv.doc_currency,
  -- v367+: multiplicamos por sign para que CNs vengan como negativo.
  inv.doc_total * inv.sign                                            AS doc_total,
  inv.doc_total_fc * inv.sign                                         AS doc_total_fc,
  inv.doc_rate,
  -- v302+ (2026-07-21): paid_to_date para calcular Cobrado / Deuda en PBI
  -- sin depender de v_facturado_cobrado_deuda_por_vendedor (que agrupa
  -- por assigned_vendor de la app; aca conservamos el criterio SlpCode
  -- de la pagina Facturacion por Vendedor).
  -- v367+: paid_to_date * sign para que en CNs sea negativo (cobrar una
  -- devolucion = plata que sale de tesoreria).
  inv.paid_to_date * inv.sign                                         AS paid_to_date,
  (inv.doc_total * inv.sign) - COALESCE(inv.paid_to_date * inv.sign, 0)
                                                                      AS saldo_ars,
  inv.discount_percent,
  inv.total_discount * inv.sign                                       AS total_discount,
  inv.sales_person_code                                               AS sales_person_code_invoice,
  -- v311+ (2026-07-22): vendedor real del cliente segun la app (source of truth).
  -- Usar este campo en los slicers del TABLERO SAR en vez de SlpCode.
  ca.assigned_vendor_app                                              AS assigned_vendor,
  -- 2026-09-11: coverage_by = vendedor que cubre presencialmente al cliente
  -- (puede diferir de assigned_vendor si hay una dupla vendedor externo +
  -- interno). Ej: PACHI cubre zona ex-MARTIN pero SANTI factura. coverage_by
  -- se setea manualmente en la app o auto por provincia (Cordoba/San Luis/
  -- Chaco/Formosa/Misiones/Corrientes/Salto BA → PACHI durante trial).
  -- coverage_trial_end_date marca cuando revisar/oficializar (default 2026-12-11).
  ca.coverage_by                                                      AS coverage_by,
  ca.coverage_trial_end_date                                          AS coverage_trial_end_date,
  inv.comments,
  inv.jrnl_memo,
  inv.payment_group_code,
  inv.series,
  inv.create_date,
  inv.update_date,
  inv.lines_count,
  -- lines_json removido 2026-07-14: cada JSON pesa 5-50KB unico -> VertiPaq
  -- no puede comprimir y explota RAM en Power BI Desktop. El aplanamiento
  -- ya vive en v_ventas_lineas (63k filas) que es la fuente real para
  -- medidas de facturacion/margen. Si algun query necesita lines_json,
  -- leerlo directo de sap_invoices_raw.lines_json o sap_credit_notes_raw.lines_json.
  inv._sync_timestamp,
  -- 2026-09-09 (Mariano): aging server-side para evitar el bug de "columna
  -- calculada DAX que se congela en cada refresh". Antes en Power BI se
  -- calculaba DIA(TODAY() - doc_due_date) y quedaba desactualizado hasta
  -- el proximo refresh - un dia de retraso hacia caer facturas fuera del
  -- bucket vencidas ($21M invisibles reportado 2026-09-08). Con estos
  -- campos calculados en BQ, cada consulta tiene aging fresco.
  -- Solo aplica a facturas open + con doc_due_date. Para CN y cerradas
  -- queda NULL (no rompe consumers).
  -- 2026-09-09 v2 (BI feedback):
  --   - timezone AR (America/Argentina/Buenos_Aires) porque refresh corre
  --     de noche AR y con UTC quedaba +1 dia.
  --   - bucket_aging removido: el modelo espera etiquetas EN ("1. Current",
  --     "2. Overdue 1-30d", ...) y las hacia coincidir con las ES anteriores
  --     rompia las 5 medidas de tramo. Ahora expongo solo dias_vencido INT
  --     y el bucket se define en DAX (una sola fuente de verdad).
  CASE
    WHEN inv.document_status = 'bost_Open' AND inv.doc_due_date IS NOT NULL AND inv.doc_kind = 'INVOICE'
      THEN DATE_DIFF(CURRENT_DATE('America/Argentina/Buenos_Aires'), inv.doc_due_date, DAY)
    ELSE NULL
  END                                                                 AS dias_vencido,
  -- 2026-09-09 v2 (BI feedback): flags para que el modelo bike-only pueda
  -- filtrar sin JOINs adicionales.
  --   es_intercompany: CSIC* = SHIMANO INC, CSPH* = SHIMANO PHILIPINE.
  --     Refacturacion del grupo; NO es deuda de canal. Antes solo estaba en
  --     v_deuda_facturas_detalle; ahora tambien aca por consistencia.
  --   es_bike: TRUE si CUALQUIERA de las lineas de la factura tiene un
  --     item del universo bike (sap_items_bike_raw, grupo SAP 100, ~7k
  --     items). Facturas mixtas (bike + pesca) tambien quedan es_bike=TRUE
  --     — decision defensiva: mejor sobre-incluir que perder.
  --     Facturas SIN lines_json (raro, legacy) quedan es_bike=NULL.
  -- 2026-09-10 v6 (BI feedback): es_intercompany desde dim_intercompany
  -- (single source of truth). Antes LIKE 'CS%' se me colaban LAZER SPORT NV
  -- y ELITE ITALY. dim_intercompany en cobranzas_bike.sql.
  (inv.card_code IN (SELECT card_code FROM `app-vendedores-shimano.shimano_app.dim_intercompany`)) AS es_intercompany,
  -- 2026-09-09 v4: es_bike a nivel CLIENTE (marca al card_code, no la
  -- factura individual). Congruente con la medida "Es Bike" del modelo PBI.
  (cb.card_code IS NOT NULL)                                             AS es_bike
FROM invoices_and_cns inv
LEFT JOIN `app-vendedores-shimano.shimano_app.sap_bp_raw` bp
  ON inv.card_code = bp.card_code
LEFT JOIN cliente_app ca
  ON ca.card_code = inv.card_code
LEFT JOIN clientes_bike cb
  ON cb.card_code = inv.card_code
-- v1073 (2026-09-25): join a la fecha de la factura original (solo aplica a NCs).
LEFT JOIN nc_base_dates ncb
  ON ncb.nc_doc_entry = inv.doc_entry
  AND inv.doc_kind = 'CREDIT_NOTE'
-- v748 (2026-08-31): filtro estricto cancelled='tNO'. Antes: la vista devolvia
-- TODOS los docs (incluyendo tYES y los cancellation docs con CANCELED='').
-- Downstream consumers (Power BI, dashboards, TABLERO SAR) tenian que aplicar
-- el filtro cada vez y algunos usaban `cancelled <> 'tYES'` que deja pasar los
-- cancellation docs con flag vacio. Efecto: Anglers agosto 2026 se veia con
-- $16.562.000 en vez de los $3.312.400 reales. Ahora el filtro es centralizado
-- aca: solo docs validos (tNO) - excluye tYES y los cancellation docs (CANCELED='').
WHERE inv.cancelled = 'tNO';


-- ============================================================
-- View 4-bis: v_sap_items_enriched (helper) — rollback 2026-07-14
-- ============================================================
-- ROLLBACK 2026-07-14: revirtio al schema original (solo sap_items_raw,
-- 755 items, sin is_in_master). El fix del 2026-07-13 (universo ampliado
-- con SKUs BIKE desde SQ/SO/PO) causaba freeze en Power BI Desktop del
-- usuario durante el refresh full - la maquina con 8GB RAM no podia
-- recomprimir VertiPaq desde cero con el nuevo schema. Al revertir al
-- schema original, PBI ve refresh incremental normal y no cuelga.
--
-- Contexto historico y disenio del fix + intento de rollback quirurgico
-- (WHERE is_in_master=TRUE) documentados en git log
-- (commits e5cef77 fix, 7729ced rollback quirurgico, 2026-07-14 rollback total).
--
-- El gap huerfano (1454 SKUs BIKE con backorder invisible) queda
-- pendiente. Cuando el user tenga mas RAM o migre a Power BI Service,
-- se puede reintroducir el fix (ver PLAN_POWERBI.md o el commit e5cef77
-- para la version amplia).
--
-- FIX 2026-07-13: sync_sap_to_bigquery.py filtra Items por
-- ItemsGroupCode eq PESCA (~755 items). SKUs BIKE con backorder
-- (patas de cambio, cadenas, shifters) NUNCA llegan a sap_items_raw,
-- entonces v_backorder_lineas los mostraba con item_name/familia/stock
-- en blanco y v_inventario no los listaba directamente. Ahora incluimos
-- todos los item_code que aparezcan en algun documento SAP abierto
-- (SQ / SO / PO), con stock=0 y familia='SIN CATALOGO' para huerfanos.
--
-- Filas resultantes: ~3.042 (755 maestro PESCA + 2.287 huerfanos con
-- actividad en algun documento abierto). No incluye sap_invoices_raw
-- para no inflar con SKUs historicos que ya no operan.
--
-- Nueva columna: is_in_master (BOOL). TRUE = existe en sap_items_raw
-- (grupo PESCA). FALSE = huerfano (venia de SQ/SO/PO). Reemplaza el
-- uso de `it.item_code IS NOT NULL` como sinonimo de "es PESCA" en
-- v_backorder_lineas y v_ventas_lineas.
--
-- Prioridad de familia_norm (sin cambios):
--   1. cat cargada en catalogo (fuente de verdad)
--   2. Overrides manuales por item_code
--   3. Regex heuristica por item_name
--   4. Si es huerfano (not is_in_master) -> 'SIN CATALOGO'
-- ============================================================
-- v756+ (2026-08-31, Mariano pedido): agregada inferencia de subfamilia_norm
-- por serie/tipo cuando fam SAP esta vacio. Ademas fix familia MONOFILAMENTO
-- (TEC60035PB antes caia en SIN CATALOGO). 108 SKUs pesca antes sin subfamilia
-- ahora clasificados 100%. Regla de oro: si SAP trae cat/fam/sub, se usan;
-- solo cuando vienen vacios se infiere por keyword del item_name.
-- Ver comentario cabecera arriba para historia completa.
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_sap_items_enriched` AS
SELECT
  it.*,
  -- =========================================================================
  -- FAMILIA
  -- =========================================================================
  CASE
    WHEN it.cat IS NOT NULL AND it.cat != '' THEN it.cat
    -- Overrides manuales por item_code (edge cases historicos)
    WHEN it.item_code IN ('CVC66H2CSA','CVC66MH2','CVC66MH4SACO','FXPR410','12843-01','55CRT12524') THEN 'CAÑAS'
    WHEN it.item_code = '471512' THEN 'FG'
    -- FG PRE-CHECK: atrapa casos ambiguos que matchearian REEL/CAÑAS
    -- (ej. "Cobertor de reel" contiene ' reel ', "KIT BAITCAST" contiene
    -- BAITCAST, "Grasa para Reels" contiene REEL, "Reel Center Shirt"
    -- contiene REEL, etc.). Debe ir ANTES de los regex CAÑAS/REEL.
    WHEN REGEXP_CONTAINS(UPPER(it.item_name),
      r'GRASA|LUBRIC|PERMALUB|WATER.REPELLANT|COBERTOR|SLAT WALL|WINDOW STICKER|TECHNICAL MATT|RUBBER MATT|LINE DISPLAY 40|SUNGLASSES DISPLAY|SUNGLASSES FLOOR|SUNGLASSES CABINET|CABINET SUNGLASSES|BAGS.*CLOTHING DISPLAY|LEDGE RUNNER|REEL CENTER|MESH CAP|PROMO SHIRT|SHIMANO PROMO') THEN 'FG'
    -- Heuristica por nombre (extendida con series de caña + monofilamento)
    WHEN REGEXP_CONTAINS(UPPER(it.item_name),
      r'CA(N|Ñ)A|SOJOURN|CRUZAR|PEJERREY|CONVERGENCE|TELESC|NRX|G\.LOOMIS|TIP ASQ|SOLARA|CLARUS|SCORPION|POISON ADRENA|WORLD SHAULA|ZODIAS|SAGUARO|EXAGE|ALIVIO SURF|STIMULA|CAIUS') THEN 'CAÑAS'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name),
      r'REEL |SPINNING REEL|BAITCASTING|FRONTAL|SPINNING FRONTAL|STELLA|BEASTMASTER|STRADIC') THEN 'REEL'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'COMBO') THEN 'COMBO'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name),
      r'MONOFILAMENTO|TECHNIUM|POWER ?PRO|KAIRIKI| LINE | LINEA|SEDAL|NYLON|FLUOROCARB|LEADER|MULTIFILAMENTO') THEN 'LINEAS'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name),
      r'STICKER|BANNER|PROMO|BUFF|GORRA|SOMBRERO|REMERA|BANDANA|KIT |BOLSA|CAJA|NECESER|CAMPING|ESTUCHE|LENTE|POLARIZADO| CAP | SHIRT|SHIMANO PROMO|PINZA|TIJERA|BOX|BAG|DISPLAY|DISP |CORTADOR|CUCHILLO|BOGAGRIP|ROD DISPLAY|FLOOR|COUNTER|GUANTE| HOOD|SPEEDMASTER|TACKLE BOX') THEN 'FG'
    ELSE it.cat
  END AS familia_norm,

  -- =========================================================================
  -- SUBFAMILIA (nuevo v756+, inferencia por serie/tipo si fam SAP vacio)
  -- =========================================================================
  CASE
    -- Priority 1: SAP fam siempre gana si esta populada (regla de oro)
    WHEN it.fam IS NOT NULL AND it.fam != '' THEN it.fam

    -- Override manual: "Rod Display combo" (20COMBORODDISP) -> DISPLAY
    WHEN it.item_code = '20COMBORODDISP' THEN 'DISPLAY'

    -- CAÑAS por serie
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'WORLD SHAULA') THEN 'WORLD SHAULA'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'POISON ADRENA') THEN 'POISON ADRENA'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'ZODIAS') THEN 'ZODIAS'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'SOJOURN') THEN 'SOJOURN'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'SAGUARO') THEN 'SAGUARO'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'SOLARA') THEN 'SOLARA'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'CONVERGENCE') THEN 'CONVERGENCE'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'CRUZAR') THEN 'CRUZAR'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'ALIVIO SURF') THEN 'ALIVIO SURF'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'EXAGE') THEN 'EXAGE'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'SCORPION') THEN 'SCORPION'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'FX PEJERREY') THEN 'FX PEJERREY'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'NEXAVE PEJERREY') THEN 'NEXAVE PEJERREY'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'STIMULA') THEN 'STIMULA'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'CLARUS') THEN 'CLARUS'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'CAIUS') THEN 'CAIUS'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'G\.LOOMIS|\bNRX\b|TIP ASQ') THEN 'G.LOOMIS/NRX'

    -- REEL por serie
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'STELLA') THEN 'STELLA'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'BEASTMASTER') THEN 'BEASTMASTER'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'STRADIC') THEN 'STRADIC'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'CURADO') THEN 'CURADO'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'\bSLX\b') THEN 'SLX'
    -- REEL fallback por tipo
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'SPINNING SALT|SPINNING SW|REEL SPINNING SALTWATER') THEN 'SPINNING SALT WATER'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'REEL SPINNING|SPINNING REEL') THEN 'SPINNING'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'BAITCASTING') THEN 'BAITCASTING'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'REEL FRONTAL SURFCASTING|FRONTAL SURFCASTING|SURFCASTING') THEN 'SURFCASTING'

    -- LINEAS
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'MONOFILAMENTO|TECHNIUM') THEN 'MONOFILAMENTO'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'POWER ?PRO') THEN 'POWER PRO'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'KAIRIKI') THEN 'KAIRIKI'

    -- FG POP (material exhibicion, no-venta) - antes que INDUMENTARIA/LENTES/etc
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'SLAT WALL|WINDOW STICKER|BANNER|RUBBER MATT|TECHNICAL MATT|MESH FLOOR|COUNTER DISPLAY|FLOOR DISPLAY|LINE DISPLAY|SUNGLASSES DISPLAY|SUNGLASSES FLOOR|SUNGLASSES CABINET|CABINET SUNGLASSES|BAGS.*CLOTHING DISPLAY|ROD DISPLAY|CTR DISPLAY|WINDOWS STICKER|\bDISPLAY\b') THEN 'POP'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'GRASA|LUBRIC|PERMALUB|WATER.REPELLANT') THEN 'LUBRICANTES'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'PINZA|TIJERA|CUCHILLO|BOGAGRIP|CORTADOR') THEN 'HERRAMIENTAS'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'LENTES|SUNGLASS|POLARIZADO|SPEEDMASTER') THEN 'LENTES'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'CAJA|TACKLE BOX|HD TACKLE') THEN 'CAJAS'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'REMERA|SHIRT|BUFF|GORRA|SOMBRERO|BANDANA| CAP | HOOD |GUANTE|MESH CAP') THEN 'INDUMENTARIA'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'COBERTOR') THEN 'ACCESORIOS'
    WHEN REGEXP_CONTAINS(UPPER(it.item_name), r'LEDGE RUNNER|SEÑUELOS TROLLING|SENUELOS TROLLING') THEN 'SEÑUELO SW'

    ELSE it.fam
  END AS subfamilia_norm
FROM `app-vendedores-shimano.shimano_app.sap_items_raw` it;


-- ============================================================
-- View 5: v_inventario
-- ============================================================
-- 1 fila por SKU pesca con la foto completa de inventario para la hoja
-- "Inventario" de Power BI:
--   * Stock actual sellable (excluye whs 05/06)
--   * Cantidad en cotizaciones abiertas (demanda potencial no cerrada)
--   * Cantidad en Sales Orders abiertas (backorder = comprometido sin entregar)
--   * Cantidad en Purchase Orders abiertas (asignado a embarque - hoy ~0)
--   * Valor inventario a costo y a precio de venta PESCA
--   * Categorizacion cat/fam/sub del catalogo (para treemap)
--   * Semaforos derivados: cobertura_meses = stock / demanda_promedio_ultimos_90d
--     (se calcula en Power BI desde v_pedidos_lines si hace falta)
--
-- Convencion "abierto":
--   - Quotations: document_status = 'bost_Open' (bost_Close = ganada o vencida).
--     Usamos SUM(qty) de las lineas abiertas.
--   - Orders: RemainingOpenQuantity por linea (SAP ya descuenta lo entregado).
--   - Purchase Orders: idem RemainingOpenQuantity.
--
-- Notas:
--   - stock_by_warehouse_json queda expuesta para que Power BI la explote
--     con un query M si arma la vista por deposito. Alternativa: crear
--     v_inventario_por_warehouse en fase posterior.
--   - COALESCE(precio) para no propagar NULLs en el valor total.
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_inventario` AS
WITH quotations_open_agg AS (
  -- BACKORDER en la logica comercial Shimano:
  -- Oferta de Venta (Sales Quotation) abierta con RemainingOpenQuantity > 0.
  -- Incluye tanto (a) SQ parcialmente atendidas (Santiago aprobo SO por parte
  -- del pedido, resto queda pendiente para el cliente) como (b) SQ intactas
  -- (todavia no procesadas por Santiago). Ambas son "asignado a cliente
  -- pendiente de entrega".
  SELECT
    JSON_VALUE(line, '$.ItemCode') AS item_code,
    SUM(SAFE_CAST(JSON_VALUE(line, '$.RemainingOpenQuantity') AS FLOAT64)) AS qty_backorder
  FROM `app-vendedores-shimano.shimano_app.sap_quotations_raw` q,
  UNNEST(JSON_EXTRACT_ARRAY(q.lines_json)) AS line
  WHERE q.document_status = 'bost_Open'
    AND COALESCE(q.cancelled, 'tNO') = 'tNO'
    AND SAFE_CAST(JSON_VALUE(line, '$.RemainingOpenQuantity') AS FLOAT64) > 0
  GROUP BY item_code
),
orders_open_agg AS (
  -- PEDIDOS EN CURSO: Sales Orders abiertas con RemainingOpenQty > 0.
  -- Ya son ventas comprometidas por Santiago, pendientes de entregar (delivery).
  -- No son backorder porque el compromiso ya paso a orden.
  SELECT
    JSON_VALUE(line, '$.ItemCode') AS item_code,
    SUM(SAFE_CAST(JSON_VALUE(line, '$.RemainingOpenQuantity') AS FLOAT64)) AS qty_pedidos_en_curso
  FROM `app-vendedores-shimano.shimano_app.sap_orders_raw` o,
  UNNEST(JSON_EXTRACT_ARRAY(o.lines_json)) AS line
  WHERE o.document_status = 'bost_Open'
    AND COALESCE(o.cancelled, 'tNO') = 'tNO'
  GROUP BY item_code
),
po_open_agg AS (
  SELECT
    JSON_VALUE(line, '$.ItemCode') AS item_code,
    SUM(SAFE_CAST(JSON_VALUE(line, '$.RemainingOpenQuantity') AS FLOAT64)) AS qty_incoming
  FROM `app-vendedores-shimano.shimano_app.sap_purchase_orders_raw` po,
  UNNEST(JSON_EXTRACT_ARRAY(po.lines_json)) AS line
  WHERE po.document_status = 'bost_Open'
    AND COALESCE(po.cancelled, 'tNO') = 'tNO'
  GROUP BY item_code
)
SELECT
  it.item_code,
  it.item_name,
  it.foreign_name,
  it.familia_norm                                                     AS familia,
  it.subfamilia_norm                                                    AS subfamilia,
  it.sub                                                              AS sub_subfamilia,
  it.valid,
  it.frozen,
  -- Stock
  it.stock_total_sellable                                             AS stock_actual,
  it.stock_by_warehouse_json,
  -- Documentos abiertos (naming Shimano):
  --   qty_backorder        = SQ abiertas pendientes (asignado a cliente sin atender)
  --   qty_pedidos_en_curso = SO abiertas pendientes (comprometido en delivery)
  --   qty_incoming         = PO abiertas (mercaderia en camino)
  COALESCE(qo.qty_backorder, 0)                                       AS qty_backorder,
  -- v311+ (2026-07-22): alias legacy para no romper visuales viejos de PBI
  -- que todavia referencian el nombre pre-rename (qty_quotations_open era
  -- el nombre hasta 2026-07-12, cuando lo cambiamos a qty_backorder). El
  -- refresh del TABLERO SAR tiraba warning "column not found" y algunos
  -- visuales quedaban en blanco. Con este alias los visuales vuelven a
  -- funcionar sin tocar el .pbix; cuando alguien identifique el visual
  -- roto y lo actualice a qty_backorder, esta columna se puede sacar.
  COALESCE(qo.qty_backorder, 0)                                       AS qty_quotations_open,
  COALESCE(oo.qty_pedidos_en_curso, 0)                                AS qty_pedidos_en_curso,
  COALESCE(po.qty_incoming, 0)                                        AS qty_incoming,
  -- Stock proyectado = actual + entrante - comprometido total (backorder + pedidos en curso)
  it.stock_total_sellable
    + COALESCE(po.qty_incoming, 0)
    - COALESCE(qo.qty_backorder, 0)
    - COALESCE(oo.qty_pedidos_en_curso, 0)                            AS stock_proyectado,
  -- Precios y costos. SAFE_CAST porque autodetect a veces tipa columnas
  -- todo-NULL como STRING (cost_last_purchase_ars hoy siempre None ->
  -- STRING en el schema BQ). Forzamos FLOAT64 para que COALESCE compile.
  SAFE_CAST(it.price_pesca_ars AS FLOAT64)                            AS price_pesca_ars,
  SAFE_CAST(it.cost_avg_ars AS FLOAT64)                               AS cost_avg_ars,
  SAFE_CAST(it.cost_last_purchase_ars AS FLOAT64)                     AS cost_last_purchase_ars,
  COALESCE(SAFE_CAST(it.cost_avg_ars AS FLOAT64),
           SAFE_CAST(it.cost_last_purchase_ars AS FLOAT64))            AS cost_efectivo_ars,
  -- Valores
  it.stock_total_sellable * COALESCE(SAFE_CAST(it.price_pesca_ars AS FLOAT64), 0.0) AS valor_inventario_venta_ars,
  it.stock_total_sellable * COALESCE(SAFE_CAST(it.cost_avg_ars AS FLOAT64),
                                     SAFE_CAST(it.cost_last_purchase_ars AS FLOAT64),
                                     0.0)                              AS valor_inventario_costo_ars,
  -- Flags derivados para semaforos rapidos en Power BI.
  -- QUEBRADO_CON_DEMANDA: sin stock Y con senial de demanda (SQ pendiente O
  -- SO abierta). Semaforo mas critico: hay clientes esperando y no tenemos.
  -- INSUFICIENTE: stock < compromiso total (backorder + pedidos en curso).
  CASE
    WHEN it.stock_total_sellable <= 0
         AND (COALESCE(qo.qty_backorder, 0) > 0 OR COALESCE(oo.qty_pedidos_en_curso, 0) > 0)
                                                                              THEN 'QUEBRADO_CON_DEMANDA'
    WHEN it.stock_total_sellable <= 0                                         THEN 'QUEBRADO'
    WHEN it.stock_total_sellable <
         COALESCE(qo.qty_backorder, 0) + COALESCE(oo.qty_pedidos_en_curso, 0) THEN 'INSUFICIENTE'
    WHEN COALESCE(qo.qty_backorder, 0) = 0
         AND COALESCE(oo.qty_pedidos_en_curso, 0) = 0
         AND it.stock_total_sellable > 0                                      THEN 'DISPONIBLE'
    ELSE 'PARCIAL'
  END                                                                 AS estado_stock,
  it._sync_timestamp
FROM `app-vendedores-shimano.shimano_app.v_sap_items_enriched` it
LEFT JOIN quotations_open_agg qo ON it.item_code = qo.item_code
LEFT JOIN orders_open_agg     oo ON it.item_code = oo.item_code
LEFT JOIN po_open_agg         po ON it.item_code = po.item_code;


-- ============================================================
-- View 6: v_inventario_por_warehouse
-- ============================================================
-- Explota stock_by_warehouse_json a UNA FILA POR (item, warehouse).
-- Util para el drill "stock por deposito" de la hoja Inventario.
-- Filtra warehouses no-vendibles (05 Marketing, 06 Devoluciones) como
-- flag para que Power BI pueda mostrarlos u ocultarlos.
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_inventario_por_warehouse` AS
WITH items_parsed AS (
  -- v756+ (2026-08-31): source cambiado a v_sap_items_enriched para acceso a
  -- familia_norm + subfamilia_norm (antes sap_items_raw directo, faltaban).
  SELECT
    it.*,
    PARSE_JSON(it.stock_by_warehouse_json, wide_number_mode => 'round') AS whs_json
  FROM `app-vendedores-shimano.shimano_app.v_sap_items_enriched` it
  WHERE it.stock_by_warehouse_json IS NOT NULL
)
SELECT
  ip.item_code,
  ip.item_name,
  ip.familia_norm                                                     AS familia,
  ip.subfamilia_norm                                                    AS subfamilia,
  whs_code                                                            AS warehouse_code,
  -- JSON subscripting json[key] SI acepta expresion dinamica (a diferencia
  -- de JSON_VALUE path). LAX_FLOAT64 tolera valores que vengan como string.
  LAX_FLOAT64(ip.whs_json[whs_code])                                  AS stock_qty,
  whs_code IN ('05', '06')                                            AS is_non_sales,
  SAFE_CAST(ip.price_pesca_ars AS FLOAT64)                            AS price_pesca_ars,
  SAFE_CAST(ip.cost_avg_ars AS FLOAT64)                               AS cost_avg_ars,
  LAX_FLOAT64(ip.whs_json[whs_code])
    * COALESCE(SAFE_CAST(ip.price_pesca_ars AS FLOAT64), 0.0)         AS valor_venta_ars,
  LAX_FLOAT64(ip.whs_json[whs_code])
    * COALESCE(SAFE_CAST(ip.cost_avg_ars AS FLOAT64),
               SAFE_CAST(ip.cost_last_purchase_ars AS FLOAT64),
               0.0)                                                   AS valor_costo_ars,
  ip._sync_timestamp
FROM items_parsed ip,
UNNEST(JSON_KEYS(ip.whs_json, 1)) AS whs_code;


-- ============================================================
-- View 7: v_ventas_lineas
-- ============================================================
-- 1 fila POR LINEA de factura SAP (UNNEST del lines_json).
-- Alimenta:
--   * Top N productos mas vendidos (unidades / facturado)
--   * Treemap Familia x Subfamilia con participacion de facturado
--   * Cobertura de stock en dias (demanda promedio ultimos N dias)
--   * Mapa/ranking de ventas por provincia (usa provincia_cliente)
--
-- Filtra facturas canceladas. La categorizacion cat/fam/sub viene del
-- LEFT JOIN con sap_items_raw (fuente de verdad del catalogo pesca).
-- SKUs que no matchean quedan con familia NULL - se pueden filtrar en PBI.
--
-- provincia_cliente: como sap_bp_raw.state esta NULL (sync BQ no lo
-- pobla), hacemos lookup a client_applications (cardCodeSap) y
-- client_master (sapCardCode). Prioridad: client_applications > master.
-- Normalizado UPPERCASE, canonizando 'CORDOBA'/'ENTRE RIOS'/'TUCUMAN'
-- (sin tildes) y unificando 'CABA' (CIUDAD AUTONOMA DE BUENOS AIRES /
-- CAPITAL FEDERAL / CIUDAD DE BUENOS AIRES).
-- ============================================================
-- Etapa 0 (21/12/2026): definicion alineada con bigquery/etapa0/nueva/v_ventas_lineas.sql.
-- Un test exige que sean iguales. Cambiar las dos juntas.
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_ventas_lineas` AS
SELECT src.*,   COALESCE(vo.vendedor_key_destino, va.vendedor_key, 'SIN_ASIGNAR') AS vendedor_key,   src.card_code AS cliente_key,   tc.tasa_usd_ars AS tc_usd,   SAFE_DIVIDE(src.importe_linea_ars, tc.tasa_usd_ars) AS importe_linea_usd,   SAFE_DIVIDE(src.cobrado_prorrateado_ars, tc.tasa_usd_ars) AS cobrado_prorrateado_usd,   SAFE_DIVIDE(src.deuda_prorrateada_ars, tc.tasa_usd_ars) AS deuda_prorrateada_usd FROM (WITH prov_lookup AS (
  SELECT card_code, provincia AS provincia_raw
  FROM (
    SELECT card_code, provincia, priority,
           ROW_NUMBER() OVER (PARTITION BY card_code ORDER BY priority) AS rn
    FROM (
      SELECT
        JSON_VALUE(data, '$.cardCodeSap') AS card_code,
        UPPER(TRIM(JSON_VALUE(data, '$.provincia'))) AS provincia,
        1 AS priority
      FROM `app-vendedores-shimano.shimano_app.client_applications_vigente`
      WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') NOT IN ('(sin provincia)', '')
      UNION ALL
      SELECT
        JSON_VALUE(data, '$.sapCardCode') AS card_code,
        UPPER(TRIM(JSON_VALUE(data, '$.provincia'))) AS provincia,
        2 AS priority
      FROM `app-vendedores-shimano.shimano_app.client_master_raw_raw_latest`
      WHERE JSON_VALUE(data, '$.sapCardCode') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') NOT IN ('(sin provincia)', '')
    )
    WHERE card_code IS NOT NULL
  )
  WHERE rn = 1
),
cliente_app AS (
  -- v311+ (2026-07-22): assignedVendor de la app como fuente de verdad
  -- del vendedor real (independiente del SlpCode con el que se cargo la
  -- factura en SAP). Ver v_facturas_sap para contexto completo.
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(
      JSON_VALUE(data, '$.assignedVendor')
      IGNORE NULLS
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS assigned_vendor_app
  FROM `app-vendedores-shimano.shimano_app.client_applications_vigente`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
),
-- v367+ (2026-07-30): UNION ALL con Credit Notes multiplicando cantidad e
-- importes por sign=-1 para que las NCs resten automaticamente cualquier
-- SUM(cantidad) o SUM(importe_linea_ars) en PBI. Sin este UNION, las NCs
-- no se veian en el pipeline (endpoint SAP separado /b1s/v1/CreditNotes)
-- y las cards de facturacion sobreestimaban el total. Bug reportado por
-- Mariano 2026-07-30: Santiago $29M vs $18.9M real (NC RC 1810 -$10.1M
-- no restaba).
invoices_and_cns AS (
  SELECT *, 1 AS sign, 'INVOICE' AS doc_kind
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw`
  UNION ALL
  SELECT *, -1 AS sign, 'CREDIT_NOTE' AS doc_kind
  FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw`
),
-- v1073 (2026-09-25): fecha_contable — atribuir NC al mes de la FACTURA
-- ORIGINAL. Ver comentario paralelo en v_facturas_sap para el fundamento.
-- Vinculo: RIN1.BaseType=13 (OINV) + RIN1.BaseEntry=OINV.DocEntry.
-- Si una NC referencia multiples facturas por sus lineas, se toma MIN.
-- MALALCO FLY SHOP: NC 1905 (22/09) contra INVOICE 18689 (21/08) →
-- fecha_contable de ambos = 2026-08-21 → neto agosto = $0.
nc_base_dates AS (
  SELECT
    nc.doc_entry AS nc_doc_entry,
    MIN(base_inv.doc_date) AS factura_base_doc_date
  FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw` nc,
       UNNEST(JSON_EXTRACT_ARRAY(nc.lines_json)) AS nc_line
  JOIN `app-vendedores-shimano.shimano_app.sap_invoices_raw` base_inv
    ON base_inv.doc_entry = SAFE_CAST(JSON_VALUE(nc_line, '$.BaseEntry') AS INT64)
    AND SAFE_CAST(JSON_VALUE(nc_line, '$.BaseType') AS INT64) = 13
  GROUP BY nc.doc_entry
),
-- v388.1 (2026-08-04): suma de LineTotal por doc, para prorratear el
-- descuento global de cabecera (total_discount) al importe de cada linea.
-- Sin este prorrateo, v_ventas_lineas mostraba el importe SIN restar el
-- descuento global (que en Shimano suele ser 17%), sobreestimando la
-- facturacion. Ejemplo: fact 18262 tenia doc_total=$33.6M pero suma de
-- LineTotal=$32.8M porque el descuento de 17% ($5.6M) va a la cuenta
-- contable 'Descuentos Concedidos' aparte. El Mayor Contable de la
-- cuenta FISH refleja el NETO post-descuento; nuestro reporte tambien
-- deberia. Fix confirmado con Mariano 2026-08-04.
sum_lines_per_doc AS (
  SELECT
    doc_kind,
    doc_entry,
    SUM(SAFE_CAST(JSON_VALUE(ln, '$.LineTotal') AS FLOAT64)) AS suma_lineas
  FROM invoices_and_cns,
       UNNEST(JSON_EXTRACT_ARRAY(lines_json)) AS ln
  GROUP BY doc_kind, doc_entry
)
SELECT
  inv.doc_entry,
  inv.doc_num,
  inv.doc_kind,                                                         -- v367+: 'INVOICE' | 'CREDIT_NOTE'
  inv.doc_date,
  EXTRACT(YEAR  FROM inv.doc_date) AS anio,
  EXTRACT(MONTH FROM inv.doc_date) AS mes,
  -- v1073 (2026-09-25): fecha_contable / mes_contable / anio_contable
  -- + nc_sin_base. Netean NCs contra el mes de la factura original.
  -- DATETIME() wrap para evitar el bug de Storage Read API con DATE puro.
  DATETIME(
    CASE
      WHEN inv.doc_kind = 'CREDIT_NOTE' AND ncb.factura_base_doc_date IS NOT NULL
        THEN ncb.factura_base_doc_date
      ELSE inv.doc_date
    END
  )                                                                     AS fecha_contable,
  EXTRACT(YEAR FROM
    CASE
      WHEN inv.doc_kind = 'CREDIT_NOTE' AND ncb.factura_base_doc_date IS NOT NULL
        THEN ncb.factura_base_doc_date
      ELSE inv.doc_date
    END
  )                                                                     AS anio_contable,
  EXTRACT(MONTH FROM
    CASE
      WHEN inv.doc_kind = 'CREDIT_NOTE' AND ncb.factura_base_doc_date IS NOT NULL
        THEN ncb.factura_base_doc_date
      ELSE inv.doc_date
    END
  )                                                                     AS mes_contable,
  (inv.doc_kind = 'CREDIT_NOTE' AND ncb.factura_base_doc_date IS NULL)  AS nc_sin_base,
  inv.card_code,
  inv.card_name,
  inv.sales_person_code,
  JSON_VALUE(line, '$.ItemCode')                                        AS item_code,
  JSON_VALUE(line, '$.Dscription')                                      AS descripcion_linea,
  -- v367+: cantidad y montos multiplicados por sign para que CNs resten.
  SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64) * inv.sign       AS cantidad,
  SAFE_CAST(JSON_VALUE(line, '$.Price') AS FLOAT64)                     AS precio_unitario,
  -- v388.1 (2026-08-04): importe_linea_ars ahora es NETO post-descuento
  -- global de cabecera. Fórmula: LineTotal * sign * (1 - total_discount / suma_lineas).
  -- Antes daba $283M (bruto), ahora da $254M (matchea Mayor Contable FISH).
  SAFE_CAST(JSON_VALUE(line, '$.LineTotal') AS FLOAT64) * inv.sign
    * (1 - SAFE_DIVIDE(COALESCE(inv.total_discount, 0), NULLIF(slp.suma_lineas, 0)))
                                                                        AS importe_linea_ars,
  -- v302+ (2026-07-21): prorrateo cobrado/deuda por linea.
  -- Permite en PBI:
  --   [Cobrado ARS] = CALCULATE(SUM(cobrado_prorrateado_ars), is_pesca=TRUE)
  --   [Deuda ARS]   = CALCULATE(SUM(deuda_prorrateada_ars),   is_pesca=TRUE)
  -- que suman exactamente [Facturacion Total] (que usa importe_linea_ars).
  -- Prorrateo lineal: cobrado_linea = importe_linea_neto * (paid_to_date / doc_total).
  -- v388.1: aplica sobre el importe NETO (post descuento global) para mantener
  -- la consistencia con importe_linea_ars.
  SAFE_CAST(JSON_VALUE(line, '$.LineTotal') AS FLOAT64) * inv.sign
    * (1 - SAFE_DIVIDE(COALESCE(inv.total_discount, 0), NULLIF(slp.suma_lineas, 0)))
    * SAFE_DIVIDE(inv.paid_to_date, inv.doc_total)                      AS cobrado_prorrateado_ars,
  SAFE_CAST(JSON_VALUE(line, '$.LineTotal') AS FLOAT64) * inv.sign
    * (1 - SAFE_DIVIDE(COALESCE(inv.total_discount, 0), NULLIF(slp.suma_lineas, 0)))
    * SAFE_DIVIDE(inv.doc_total - COALESCE(inv.paid_to_date, 0), inv.doc_total)
                                                                        AS deuda_prorrateada_ars,
  JSON_VALUE(line, '$.WarehouseCode')                                   AS warehouse_code,
  -- Categorizacion del catalogo (join con items).
  -- Parche encoding: el catalogo embebido en index.html perdio acentos/enies
  -- (bytes latin-1 leidos como UTF-8 -> U+FFFD). Reemplazamos los patrones
  -- mas comunes para que Power BI muestre "Cania"/"Accion"/etc. correctos.
  -- Fix definitivo pendiente en el build del catalogo maestro.
  REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
    it.item_name,
    'Ca�as', 'Cañas'),
    'Ca�a',  'Caña'),
    'Tama�o','Tamaño'),
    'Se�uelo','Señuelo'),
    'Acci�n','Acción'),
    'visi�n','visión'),
    'Multifunci�n','Multifunción'),
    'C�digo','Código'),
    'Jap�n','Japón'),
    'Telesc�pica','Telescópica'),
    'Se�al','Señal'),
    'a�os','años'),
    'a�o','año'),
    '�',     '')                                                    AS item_name_catalogo,
  it.familia_norm                                                       AS familia,
  it.subfamilia_norm                                                    AS subfamilia,
  it.sub                                                                AS sub_subfamilia,
  -- is_pesca = TRUE si el SKU existe en sap_items_raw (grupo 102 PESCA).
  -- Permite filtrar en PBI para vistas PESCA-solo vs Shimano-entera.
  it.item_code IS NOT NULL                                              AS is_pesca,
  -- 2026-10-24 — es_bike_por_cliente = TRUE si el cliente tiene u_division='1'
  -- (criterio Juan Paiva, mismo que v_rentabilidad_bike). Es INDEPENDIENTE de
  -- is_pesca: un cliente puede ser BIKE por u_division y ocasionalmente
  -- comprar items del grupo PESCA (102), o un cliente u_division='2' puede
  -- comprar un item que NO es grupo 102 (bike/merch). PBI puede migrar sus
  -- filtros bike de `is_pesca = FALSE` a `es_bike_por_cliente = TRUE` para
  -- alinearse con el criterio de Juan. NO se toca is_pesca (lo consumen
  -- forecast PESCA, snapshot email, facturacion_snapshot Firestore).
  (bp.u_division = '1')                                                 AS es_bike_por_cliente,
  -- Provincia canonizada del cliente (para mapa/ranking por region).
  CASE
    WHEN prov.provincia_raw IN ('CIUDAD AUTÓNOMA DE BUENOS AIRES',
                                'CAPITAL FEDERAL',
                                'CIUDAD DE BUENOS AIRES') THEN 'CABA'
    WHEN prov.provincia_raw = 'CÓRDOBA'    THEN 'CORDOBA'
    WHEN prov.provincia_raw = 'ENTRE RÍOS' THEN 'ENTRE RIOS'
    WHEN prov.provincia_raw = 'TUCUMÁN'    THEN 'TUCUMAN'
    WHEN prov.provincia_raw = 'RÍO NEGRO'  THEN 'RIO NEGRO'
    WHEN prov.provincia_raw = 'NEUQUÉN'    THEN 'NEUQUEN'
    ELSE prov.provincia_raw
  END                                                                   AS provincia_cliente,
  -- v311+ (2026-07-22): vendedor real del cliente segun la app (fuente
  -- de verdad del negocio). Usar en slicers PBI en lugar del SlpCode
  -- SAP que esta inconsistente en decenas de facturas.
  ca.assigned_vendor_app                                                AS assigned_vendor,
  inv._sync_timestamp
FROM invoices_and_cns inv,
UNNEST(JSON_EXTRACT_ARRAY(inv.lines_json)) AS line
LEFT JOIN sum_lines_per_doc slp
  ON slp.doc_kind = inv.doc_kind AND slp.doc_entry = inv.doc_entry
LEFT JOIN `app-vendedores-shimano.shimano_app.v_sap_items_enriched` it
  ON it.item_code = JSON_VALUE(line, '$.ItemCode')
LEFT JOIN prov_lookup prov
  ON prov.card_code = inv.card_code
LEFT JOIN cliente_app ca
  ON ca.card_code = inv.card_code
-- 2026-10-24: JOIN a sap_bp_raw por card_code para exponer es_bike_por_cliente
-- (bp.u_division = '1'). card_code es unico en sap_bp_raw (verificado 2026-10-24,
-- 0 duplicados) por lo que el JOIN NO duplica filas.
LEFT JOIN `app-vendedores-shimano.shimano_app.sap_bp_raw` bp
  ON bp.card_code = inv.card_code
-- v1073 (2026-09-25): fecha de la factura original para NCs (netea contra su mes).
LEFT JOIN nc_base_dates ncb
  ON ncb.nc_doc_entry = inv.doc_entry
  AND inv.doc_kind = 'CREDIT_NOTE'
-- v748 (2026-08-31): filtro estricto cancelled='tNO'. Antes: COALESCE(cancelled,'tNO')='tNO'
-- que trataba NULL/vacio como 'tNO' -> incluia los documentos de CANCELACION
-- (SAP crea un doc espejo con CANCELED='' cuando anula una factura). Efecto
-- del bug: Anglers (CardCode C33651833669) agosto 2026 sumaba $16.562.000 con
-- 5 docs cuando la unica valida es DocNum 18840 = $3.312.400. Los DocNum
-- 18824/26/28/39 tienen CANCELED='' y deben excluirse igual que las tYES.
WHERE inv.cancelled = 'tNO') src LEFT JOIN `app-vendedores-shimano.shimano_app.vendedor_aliases` va ON va.alias = UPPER(TRIM(src.assigned_vendor)) LEFT JOIN `app-vendedores-shimano.shimano_app.vendedor_overrides` vo ON vo.alias_origen = UPPER(TRIM(src.assigned_vendor)) AND src.doc_date BETWEEN vo.fecha_desde AND vo.fecha_hasta LEFT JOIN `app-vendedores-shimano.shimano_app.v_dim_tipo_cambio_ffill` tc ON tc.fecha = src.doc_date;


-- ============================================================
-- View 8: v_backorder_lineas
-- ============================================================
-- Granularidad LINEA: 1 fila por (SQ abierta, item_code, cliente).
-- Alimenta la tabla "Top Backorder" del dashboard.
--
-- BACKORDER en la logica Shimano:
--   Oferta de Venta (Sales Quotation) abierta con RemainingOpenQuantity > 0.
--   Incluye tanto SQ parcialmente atendidas (Santiago hizo SO por parte, resto
--   queda pendiente) como SQ intactas (aun no procesadas). Ambas = "asignado
--   a cliente pendiente de entrega".
--
-- Columnas:
--   sq_doc_entry/num/date = documento de la Sales Quotation.
--   pedido    = qty original de la linea de SQ.
--   pendiente = qty todavia sin cubrir por SO/Delivery/Invoice.
--   estado    = ASIGNADO (hay PO con fecha) / SIN ASIGNAR (sin embarque).
--
-- Nota historica: antes esta view leia de sap_orders_raw (SO), que en la
-- logica Shimano son "pedidos en curso" (ya comprometidos), no backorder.
-- Fix 2026-07-12 sobre feedback del user (flujo cotizacion 1200 -> SO 1000
-- + SQ pendiente 200 = backorder).
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_backorder_lineas` AS
WITH po_prox AS (
  SELECT
    JSON_VALUE(line, '$.ItemCode') AS item_code,
    MIN(po.doc_due_date) AS prox_embarque_date,
    SUM(SAFE_CAST(JSON_VALUE(line, '$.RemainingOpenQuantity') AS FLOAT64)) AS qty_incoming
  FROM `app-vendedores-shimano.shimano_app.sap_purchase_orders_raw` po,
  UNNEST(JSON_EXTRACT_ARRAY(po.lines_json)) AS line
  WHERE po.document_status = 'bost_Open'
    AND COALESCE(po.cancelled, 'tNO') = 'tNO'
    AND SAFE_CAST(JSON_VALUE(line, '$.RemainingOpenQuantity') AS FLOAT64) > 0
  GROUP BY item_code
),
-- v474 (2026-08-12): SQs que tienen una Nota de Credito descendiente por
-- la cadena SQ -> SO -> Invoice -> NC. Estas SQs, si tienen un duplicado
-- del mismo cliente/total, inflan el backorder. Reportado por Mariano
-- caso RICARDO FABIAN BLANCO GOITIA: SQ 25797 (48394) con NC 1810
-- descendiente + SQ 25879 (48562) sin NC -> ambas open sumaban backorder
-- x2. Fix: excluir del backorder la SQ con NC cuando hay duplicado.
-- BaseType SAP B1: 13=Invoice, 17=SalesOrder, 23=Quotation.
sqs_con_nc_descendiente AS (
  SELECT DISTINCT SAFE_CAST(JSON_VALUE(so_line, '$.BaseEntry') AS INT64) AS sq_doc_entry
  FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw` nc,
  UNNEST(JSON_EXTRACT_ARRAY(nc.lines_json)) AS nc_line
  JOIN `app-vendedores-shimano.shimano_app.sap_invoices_raw` inv
    ON inv.doc_entry = SAFE_CAST(JSON_VALUE(nc_line, '$.BaseEntry') AS INT64)
    AND SAFE_CAST(JSON_VALUE(nc_line, '$.BaseType') AS INT64) = 13,
  UNNEST(JSON_EXTRACT_ARRAY(inv.lines_json)) AS inv_line
  JOIN `app-vendedores-shimano.shimano_app.sap_orders_raw` so
    ON so.doc_entry = SAFE_CAST(JSON_VALUE(inv_line, '$.BaseEntry') AS INT64)
    AND SAFE_CAST(JSON_VALUE(inv_line, '$.BaseType') AS INT64) = 17,
  UNNEST(JSON_EXTRACT_ARRAY(so.lines_json)) AS so_line
  WHERE SAFE_CAST(JSON_VALUE(so_line, '$.BaseType') AS INT64) = 23
    AND COALESCE(nc.cancelled, 'tNO') = 'tNO'
),
-- SQs que estan open + tienen NC descendiente + existe OTRA SQ open del
-- mismo cliente con mismo doc_total en +/-15 dias. Esas son las que
-- inflan y hay que excluir.
sqs_a_excluir AS (
  SELECT DISTINCT o1.doc_entry AS sq_doc_entry
  FROM `app-vendedores-shimano.shimano_app.sap_quotations_raw` o1
  JOIN `app-vendedores-shimano.shimano_app.sap_quotations_raw` o2
    ON o1.card_code = o2.card_code
    AND o1.doc_total = o2.doc_total
    AND o1.doc_entry != o2.doc_entry
    AND ABS(DATE_DIFF(o1.doc_date, o2.doc_date, DAY)) <= 15
  WHERE o1.document_status = 'bost_Open'
    AND o2.document_status = 'bost_Open'
    AND COALESCE(o1.cancelled, 'tNO') = 'tNO'
    AND COALESCE(o2.cancelled, 'tNO') = 'tNO'
    AND o1.doc_entry IN (SELECT sq_doc_entry FROM sqs_con_nc_descendiente)
)
SELECT
  o.doc_entry                                                           AS sq_doc_entry,
  o.doc_num                                                             AS sq_doc_num,
  o.doc_date                                                            AS sq_doc_date,
  JSON_VALUE(line, '$.ItemCode')                                        AS sku,
  -- Mismo parche encoding que v_ventas_lineas (catalogo con U+FFFD por
  -- bytes latin-1 leidos como UTF-8). Fix definitivo pendiente en build.
  REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
    it.item_name,
    'Ca�as', 'Cañas'),
    'Ca�a',  'Caña'),
    'Tama�o','Tamaño'),
    'Se�uelo','Señuelo'),
    'Acci�n','Acción'),
    'visi�n','visión'),
    'Multifunci�n','Multifunción'),
    'C�digo','Código'),
    'Jap�n','Japón'),
    'Telesc�pica','Telescópica'),
    'Se�al','Señal'),
    'a�os','años'),
    'a�o','año'),
    '�',     '')                                                        AS producto,
  it.familia_norm                                                       AS familia,
  it.subfamilia_norm                                                    AS subfamilia,
  it.item_code IS NOT NULL                                              AS is_pesca,
  it.stock_total_sellable                                               AS stock_actual,
  SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64)                  AS pedido,
  SAFE_CAST(JSON_VALUE(line, '$.RemainingOpenQuantity') AS FLOAT64)     AS pendiente,
  SAFE_CAST(JSON_VALUE(line, '$.Price') AS FLOAT64)                     AS precio_unitario,
  o.card_code                                                           AS cliente_code,
  COALESCE(bp.card_name, o.card_name)                                   AS cliente_nombre,
  bp.city                                                               AS cliente_ciudad,
  po.prox_embarque_date,
  po.qty_incoming,
  IF(po.prox_embarque_date IS NOT NULL, 'ASIGNADO', 'SIN ASIGNAR')      AS estado,
  o._sync_timestamp
FROM `app-vendedores-shimano.shimano_app.sap_quotations_raw` o,
UNNEST(JSON_EXTRACT_ARRAY(o.lines_json)) AS line
LEFT JOIN `app-vendedores-shimano.shimano_app.v_sap_items_enriched` it
  ON it.item_code = JSON_VALUE(line, '$.ItemCode')
LEFT JOIN `app-vendedores-shimano.shimano_app.sap_bp_raw` bp
  ON bp.card_code = o.card_code
LEFT JOIN po_prox po
  ON po.item_code = JSON_VALUE(line, '$.ItemCode')
WHERE o.document_status = 'bost_Open'
  AND COALESCE(o.cancelled, 'tNO') = 'tNO'
  AND SAFE_CAST(JSON_VALUE(line, '$.RemainingOpenQuantity') AS FLOAT64) > 0
  -- v474: excluir SQs duplicadas donde una tiene NC descendiente. Ver CTE
  -- sqs_a_excluir arriba para el criterio completo.
  AND o.doc_entry NOT IN (SELECT sq_doc_entry FROM sqs_a_excluir);


-- ============================================================
-- View 9: v_targets
-- ============================================================
-- Targets mensuales de facturacion en ARS, cargados por el gerente
-- desde el modal Targets de la app (coleccion Firestore `targets`).
-- Sincronizados a targets_raw via sync_sap_to_bigquery.py cada 30 min.
--
-- Esquema pedido por el usuario para consumo directo en Power BI:
--   slp_code        INT64    codigo vendedor SAP (mapeo hardcoded, ver abajo)
--   vendedor        STRING   nombre completo del vendedor (formato SAP)
--   anio            INT64
--   mes             INT64    1-12 (convertido desde 0-11 de Firestore)
--   target_ars      FLOAT64
--   _sync_timestamp TIMESTAMP
--
-- Mapeo vendorKey -> SlpCode HARDCODED en el CASE de abajo:
--   Gonzalo de la Rosa    -> 50
--   Mauricio Gil          -> 51
--   Ioannis Palkoudakis   -> 52
--   Santiago Esteban      -> 53
--   Federico Castelanelli -> 54
--   Martin Boiero         -> 55
--   Pachi                 -> 99 (sintetico, sin codigo propio en SAP)
--   Jonathan              -> 98 (sintetico, sin codigo propio en SAP)
--
-- HISTORIA / ADVERTENCIA (2026-07-14):
--   * Firestore sap_vendors tiene el mapeo corrido en -1 (49-54 en vez
--     de 50-55). Ese doc es una carga vieja errada de la app; el
--     canonico definido por el usuario es 50-55.
--   * SAP prod (SHIMANO_SAU) al 2026-07-14 aun NO tiene creados los
--     SlpCodes 50-55 - solo estan hasta 19 + 33 (Mariano) + 56. SEIDOR
--     los va a crear como parte del lanzamiento. Verificar los codes
--     efectivos en /SalesPersons cuando SEIDOR confirme (bloqueante
--     historico de la seccion 2 del README).
--   * SlpCode 49 se reserva a Mariano Erbino (admin), NUNCA es un
--     vendedor comercial - excluido explicitamente por regla del user.
--
-- DEDUP garantizado: doc ID en Firestore es {seller}_{year}_{MM}
-- (unico por combinacion), y el sync usa WRITE_TRUNCATE a targets_raw,
-- entonces la vista no puede tener duplicados por construccion.
-- ============================================================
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


-- ============================================================
-- View 10: v_deuda_por_vendedor (2026-07-20)
-- ============================================================
-- Facturas SAP abiertas con saldo pendiente, agrupadas por vendedor de la
-- APP (no por SalesPersonCode del BP, que hoy tiene codigos historicos
-- Baraldo).
--
-- Contexto (pedido de Pablo por Teams 2026-07-20):
--   "quiero ver cuanto lleva facturado cada vendedor, por el tema del
--   target tambien, y si tiene pedidos pendientes de pagar por ejemplo"
--
-- Estrategia:
--   1. Filtrar sap_invoices_raw: bost_Open + tNO + saldo>0 (usando
--      paid_to_date que se agrego en v302).
--   2. LEFT JOIN client_applications_raw_latest por card_code para
--      obtener el assignedVendor de la app.
--   3. Solo mostrar facturas de clientes pesca (asignados a algun
--      vendedor pesca de la app). Los clientes BIKE se descartan.
--
-- Nota SlpCode: NO usamos sap_invoices_raw.sales_person_code para
-- agrupar. Motivo: SAP prod hoy tiene codigos historicos (1,2,9,11,12,
-- 14,19,23,34) que corresponden a vendedores era Baraldo. Los codigos
-- 50-55 de nuestros vendedores app recien empezaron a usarse (SlpCode
-- 53 y 54 aparecen en pocas facturas 2026-07). Agrupar por assignedVendor
-- de la app es mas util operativamente: muestra la deuda "de mis
-- clientes" independiente de quien facturo historicamente.
--
-- Schema de salida:
--   assigned_vendor  STRING    vendorKey app ("GONZALO DE LA ROSA", etc)
--   facturas_pendientes    INT64     cantidad de facturas abiertas
--   clientes_con_deuda     INT64     cantidad de card_codes distintos
--   deuda_total_ars        FLOAT64   suma de saldos pendientes
--   deuda_vencida_ars      FLOAT64   suma solo de facturas con due_date < hoy
--   deuda_al_dia_ars       FLOAT64   suma de facturas con due_date >= hoy
--   proxima_vencimiento    DATE      MIN(doc_due_date) del vendedor
--   _sync_timestamp        TIMESTAMP
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_deuda_por_vendedor` AS
WITH facturas_abiertas AS (
  SELECT
    inv.card_code,
    inv.doc_entry,
    inv.doc_num,
    inv.doc_date,
    inv.doc_due_date,
    SAFE_CAST(inv.doc_total AS FLOAT64) - COALESCE(SAFE_CAST(inv.paid_to_date AS FLOAT64), 0) AS saldo_ars,
    inv._sync_timestamp
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw` inv
  WHERE inv.document_status = 'bost_Open'
    AND inv.cancelled = 'tNO'
    AND SAFE_CAST(inv.doc_total AS FLOAT64) - COALESCE(SAFE_CAST(inv.paid_to_date AS FLOAT64), 0) > 0.01
),
clientes_app AS (
  -- Mapeo cardCode -> assignedVendor desde client_applications.
  -- Un mismo cardCode puede existir en varios docs (raro pero puede pasar).
  -- ARRAY_AGG + LIMIT 1 para deduplicar tomando el primero.
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(
      JSON_VALUE(data, '$.assignedVendor')
      IGNORE NULLS
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS assigned_vendor
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
),
enriquecido AS (
  SELECT
    fa.card_code,
    fa.doc_entry,
    fa.doc_num,
    fa.doc_date,
    fa.doc_due_date,
    fa.saldo_ars,
    fa._sync_timestamp,
    ca.assigned_vendor
  FROM facturas_abiertas fa
  INNER JOIN clientes_app ca USING (card_code)
  WHERE ca.assigned_vendor IS NOT NULL
    AND ca.assigned_vendor != ''
    AND ca.assigned_vendor IN (
      -- 2026-09-09: agregado PACHI. MARTIN se mantiene para historico.
      'GONZALO DE LA ROSA', 'MAURICIO GIL', 'IOANNIS PALKOUDAKIS',
      'SANTIAGO ESTEBAN', 'FEDERICO CASTELANELLI', 'MARTIN BOIERO',  -- PACHI removido 2026-09-11 (Diego)
      'JONATHAN'  -- 2026-12-22
    )
)
SELECT
  assigned_vendor,
  COUNT(*) AS facturas_pendientes,
  COUNT(DISTINCT card_code) AS clientes_con_deuda,
  ROUND(SUM(saldo_ars), 2) AS deuda_total_ars,
  -- 2026-09-09 v2 (BI feedback): timezone AR (refresh de noche AR con UTC quedaba +1d).
  ROUND(SUM(CASE WHEN doc_due_date < CURRENT_DATE('America/Argentina/Buenos_Aires') THEN saldo_ars ELSE 0 END), 2) AS deuda_vencida_ars,
  ROUND(SUM(CASE WHEN doc_due_date >= CURRENT_DATE('America/Argentina/Buenos_Aires') THEN saldo_ars ELSE 0 END), 2) AS deuda_al_dia_ars,
  MIN(doc_due_date) AS proxima_vencimiento,
  MAX(_sync_timestamp) AS _sync_timestamp
FROM enriquecido
GROUP BY assigned_vendor;


-- ============================================================
-- View 10-bis: v_deuda_facturas_detalle (2026-07-20, patched 2026-09-07)
-- ============================================================
-- Drill-down de v_deuda_por_vendedor: 1 fila por factura abierta.
-- Permite tabla detalle en Power BI mostrando cada factura por vendedor.
--
-- v2 (2026-09-07): bug fix + agregados de cobranzas Bike, en cobranzas_bike.sql.
-- Desde el error 8 de la etapa 0 las dos copias son iguales (ver la nota de abajo).
-- ============================================================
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
-- View 11: v_facturado_cobrado_deuda_por_vendedor (2026-07-20)
-- ============================================================
-- La foto completa por vendedor de la app: cuanto facturo (total emitido),
-- cuanto cobro (paid_to_date acumulado) y cuanto deben.
--
-- Granularidad: 1 fila por (vendedor, anio, mes) para poder filtrar en PBI.
-- La deuda solo cuenta facturas ABIERTAS (bost_Open + saldo > 0); el
-- facturado y cobrado cuentan tanto Open como Closed (para tener la foto
-- historica completa de facturacion).
--
-- Verificacion matematica esperada:
--   facturado_ars = cobrado_ars + deuda_ars   (por vendedor, considerando
--   todas las facturas, abiertas y cerradas)
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_facturado_cobrado_deuda_por_vendedor` AS
WITH facturas AS (
  SELECT
    inv.card_code,
    inv.doc_date,
    EXTRACT(YEAR FROM inv.doc_date) AS anio,
    EXTRACT(MONTH FROM inv.doc_date) AS mes,
    SAFE_CAST(inv.doc_total AS FLOAT64) AS doc_total_ars,
    COALESCE(SAFE_CAST(inv.paid_to_date AS FLOAT64), 0) AS paid_to_date_ars,
    inv.document_status,
    inv.cancelled
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw` inv
  WHERE inv.cancelled = 'tNO'  -- No contamos facturas anuladas
    AND inv.doc_date IS NOT NULL
),
clientes_app AS (
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(
      JSON_VALUE(data, '$.assignedVendor')
      IGNORE NULLS
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS assigned_vendor
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
),
enriquecido AS (
  SELECT
    ca.assigned_vendor,
    f.anio,
    f.mes,
    f.doc_total_ars,
    f.paid_to_date_ars,
    -- Deuda solo cuenta facturas abiertas con saldo real > 0.
    -- Si esta cerrada, el saldo es 0 (aunque el saldo calculado
    -- pueda tener redondeo residual).
    CASE
      WHEN f.document_status = 'bost_Open'
       AND (f.doc_total_ars - f.paid_to_date_ars) > 0.01
      THEN (f.doc_total_ars - f.paid_to_date_ars)
      ELSE 0
    END AS saldo_pendiente_ars
  FROM facturas f
  INNER JOIN clientes_app ca USING (card_code)
  WHERE ca.assigned_vendor IN (
    -- 2026-09-09: agregado PACHI. MARTIN se mantiene para historico.
    'GONZALO DE LA ROSA', 'MAURICIO GIL', 'IOANNIS PALKOUDAKIS',
    'SANTIAGO ESTEBAN', 'FEDERICO CASTELANELLI', 'MARTIN BOIERO', 'PACHI',
    'JONATHAN'  -- 2026-12-22
  )
)
SELECT
  assigned_vendor,
  anio,
  mes,
  COUNT(*) AS facturas_emitidas,
  ROUND(SUM(doc_total_ars), 2) AS facturado_ars,
  ROUND(SUM(paid_to_date_ars), 2) AS cobrado_ars,
  ROUND(SUM(saldo_pendiente_ars), 2) AS deuda_ars,
  CURRENT_TIMESTAMP() AS _sync_timestamp
FROM enriquecido
GROUP BY assigned_vendor, anio, mes;


-- ============================================================
-- View 12: v_rendiciones (2026-07-22)
-- ============================================================
-- 1 fila por rendicion de gasto. Solo `tipo='gasto'` (excluye solicitudes
-- de anticipo). Alimenta el dashboard "Rendiciones" de Power BI:
--   * KPIs: total rendido, ticket promedio, monto pendiente aprobacion,
--     % con comprobante fiscal
--   * Grafico gasto por vendedor + evolucion diaria
--   * Distribucion por concepto (COMBUSTIBLE/COMIDA/HOSPEDAJE/PEAJE/
--     TRASLADO/OTROS) - el campo `descripcion` de la app ES el concepto
--   * Modo de pago (RECARGABLE/CORPORATIVA/EFECTIVO)
--   * Local vs Regional (divisionGasto)
--   * Alertas: sin comprobante, pendientes, duplicados (ver v_rendiciones_duplicados)
--
-- Naming: usamos `concepto` en la vista aunque en el doc se llame
-- `descripcion` (mas claro para el usuario final de Power BI, que ve
-- "concepto de gasto" como categoria).
--
-- Foto ticket (v308+): preferir fotoTicketUrl (Storage) sobre fotoTicket
-- (base64 legacy). Los 45 docs pre-v308 se retro-migraron con
-- scripts/migrate_rendiciones_foto_to_storage.py el 2026-07-22.
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_rendiciones` AS
SELECT
  document_id                                                         AS rendicion_id,
  JSON_VALUE(data, '$.ownerUid')                                      AS owner_uid,
  JSON_VALUE(data, '$.ownerEmail')                                    AS owner_email,
  JSON_VALUE(data, '$.ownerName')                                     AS owner_name,
  JSON_VALUE(data, '$.vendor')                                        AS vendor,
  JSON_VALUE(data, '$.status')                                        AS status,
  JSON_VALUE(data, '$.descripcion')                                   AS concepto,
  JSON_VALUE(data, '$.tipoGasto')                                     AS tipo_gasto,
  JSON_VALUE(data, '$.modoPago')                                      AS modo_pago,
  JSON_VALUE(data, '$.moneda')                                        AS moneda,
  JSON_VALUE(data, '$.divisionGasto')                                 AS division_gasto,
  SAFE_CAST(JSON_VALUE(data, '$.importe') AS FLOAT64)                 AS importe_ars,
  SAFE_CAST(JSON_VALUE(data, '$.importeUsd') AS FLOAT64)              AS importe_usd,
  JSON_VALUE(data, '$.numeroTicket')                                  AS numero_ticket,
  JSON_VALUE(data, '$.observaciones')                                 AS observaciones,
  JSON_VALUE(data, '$.approverEmail')                                 AS approver_email,
  JSON_VALUE(data, '$.approvedByEmail')                               AS approved_by_email,
  -- createdAt en Firestore serializa como {_seconds, _nanoseconds}.
  -- Convertimos a TIMESTAMP + DATE para PBI.
  TIMESTAMP_SECONDS(SAFE_CAST(JSON_VALUE(data, '$.createdAt._seconds') AS INT64))
                                                                      AS created_at,
  DATE(TIMESTAMP_SECONDS(SAFE_CAST(JSON_VALUE(data, '$.createdAt._seconds') AS INT64)),
       'America/Argentina/Buenos_Aires')                              AS fecha_gasto,
  EXTRACT(YEAR FROM DATE(TIMESTAMP_SECONDS(SAFE_CAST(JSON_VALUE(data, '$.createdAt._seconds') AS INT64)),
                          'America/Argentina/Buenos_Aires'))          AS anio,
  EXTRACT(MONTH FROM DATE(TIMESTAMP_SECONDS(SAFE_CAST(JSON_VALUE(data, '$.createdAt._seconds') AS INT64)),
                           'America/Argentina/Buenos_Aires'))         AS mes,
  EXTRACT(DAY FROM DATE(TIMESTAMP_SECONDS(SAFE_CAST(JSON_VALUE(data, '$.createdAt._seconds') AS INT64)),
                         'America/Argentina/Buenos_Aires'))           AS dia,
  TIMESTAMP_SECONDS(SAFE_CAST(JSON_VALUE(data, '$.approvedAt._seconds') AS INT64))
                                                                      AS approved_at,
  -- Foto ticket: preferir Storage URL sobre base64 legacy (aunque
  -- despues del retro-migrate solo debe quedar la URL).
  COALESCE(
    JSON_VALUE(data, '$.fotoTicketUrl'),
    JSON_VALUE(data, '$.fotoTicket')
  )                                                                   AS foto_ticket_url,
  -- Flags derivados para semaforos rapidos en Power BI.
  JSON_VALUE(data, '$.tipoGasto') IN ('FACTURA A', 'GASTO CON COMPROBANTE')
                                                                      AS tiene_comprobante_fiscal,
  JSON_VALUE(data, '$.status') = 'pending_approval'                   AS pendiente_aprobacion,
  JSON_VALUE(data, '$.status') = 'rejected'                           AS rechazada,
  timestamp                                                           AS last_operation_at,
  operation                                                           AS last_operation
FROM `app-vendedores-shimano.shimano_app.rendiciones_raw_raw_latest`
WHERE operation <> 'DELETE'
  AND JSON_VALUE(data, '$.tipo') = 'gasto';


-- ============================================================
-- View 13: v_rendiciones_duplicados (2026-07-22)
-- ============================================================
-- Alerta de control: detecta rendiciones sospechosas de duplicado.
-- Criterio: mismo vendor + misma fecha + mismo importe con count > 1.
--
-- Un vendedor podria legitimamente tener 2 gastos iguales el mismo dia
-- (ej: 2 cafes de $2000 en la misma jornada), pero el approver deberia
-- revisar cada caso. La vista NO borra ni marca automaticamente, solo
-- expone para revision.
--
-- Uso en PBI: cargar la vista, mostrar como tabla en la seccion Alertas
-- con drill-down a v_rendiciones filtrando por (vendor, fecha, importe).
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_rendiciones_duplicados` AS
SELECT
  vendor,
  owner_email,
  fecha_gasto,
  importe_ars,
  COUNT(*)                                                            AS cantidad_duplicados,
  STRING_AGG(rendicion_id, ', ')                                      AS ids_afectados,
  STRING_AGG(DISTINCT concepto, ' / ')                                AS conceptos,
  STRING_AGG(DISTINCT tipo_gasto, ' / ')                              AS tipos_gasto,
  ARRAY_AGG(status)                                                   AS estados,
  MIN(created_at)                                                     AS primero_creado,
  MAX(created_at)                                                     AS ultimo_creado
FROM `app-vendedores-shimano.shimano_app.v_rendiciones`
WHERE vendor IS NOT NULL AND vendor != ''
GROUP BY vendor, owner_email, fecha_gasto, importe_ars
HAVING COUNT(*) > 1;


-- ============================================================
-- View 14: v_campanias_progreso  (2026-07-30, v367+)
-- ============================================================
-- 1 fila por campania con progreso agregado sobre TODO el rango [start_date, end_date].
-- Cruza `campaigns_raw` con `v_ventas_lineas` (facturado SAP = venta REAL, no pedido).
-- Alimenta la hoja "CAMPAÑAS" del TABLERO SAR (Power BI).
--
-- Reglas de cruce:
--   * doc_date de la factura BETWEEN campania.start_date AND campania.end_date.
--   * item_code de la linea IN UNNEST(campania.skus_json).
--   * Filtro de scope:
--       - scope='all'      -> todas las ventas del rango + SKUs.
--       - scope='province' -> WHERE provincia_cliente IN scope_values.
--       - scope='vendor'   -> WHERE assigned_vendor  IN scope_values.
--
-- Metricas:
--   realizado_qty       = SUM(cantidad) de las lineas que caen en el filtro.
--   realizado_ars       = SUM(importe_linea_ars) de las mismas lineas.
--   pct_cumplimiento    = (realizado / target) * 100, segun target_type:
--                         - target_type='units' -> divide por realizado_qty
--                         - target_type='money' -> divide por realizado_ars
--   dias_transcurridos  = DATE_DIFF(LEAST(CURRENT_DATE, end_date), start_date, DAY) + 1
--   dias_totales        = DATE_DIFF(end_date, start_date, DAY) + 1
--   dias_restantes      = GREATEST(DATE_DIFF(end_date, CURRENT_DATE, DAY), 0)
--   activa              = CURRENT_DATE BETWEEN start_date AND end_date AND NOT archived
--
-- Notas:
--   * Campanias sin skus (skus_count=0) quedan con 0 realizado (no matchea nada).
--   * scope='province' compara UPPERCASE strings normalizados (v_ventas_lineas
--     ya canoniza CABA/CORDOBA/etc; scope_values de la app se guarda tal cual
--     lo elige el gerente en el modal — validar en PBI si aparecen mismatches).
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_campanias_progreso` AS
WITH c AS (
  SELECT
    campaign_id, name, familia, subfamilia, skus_json, skus_count,
    target_type, target_amount,
    start_date, end_date, scope, scope_values_json,
    created_by_email, created_at, archived, archived_at,
    ARRAY(SELECT JSON_EXTRACT_SCALAR(sku) FROM UNNEST(JSON_EXTRACT_ARRAY(skus_json)) sku) AS skus,
    ARRAY(SELECT JSON_EXTRACT_SCALAR(v)   FROM UNNEST(JSON_EXTRACT_ARRAY(scope_values_json)) v) AS scope_values
  FROM `app-vendedores-shimano.shimano_app.campaigns_raw`
),
matched_lines AS (
  SELECT
    c.campaign_id,
    v.item_code,
    v.doc_date,
    v.cantidad,
    v.importe_linea_ars,
    v.assigned_vendor,
    v.provincia_cliente
  FROM c
  JOIN `app-vendedores-shimano.shimano_app.v_ventas_lineas` v
    ON v.item_code IN UNNEST(c.skus)
   AND v.doc_date BETWEEN c.start_date AND c.end_date
  WHERE
    c.scope = 'all'
    OR (c.scope = 'province' AND v.provincia_cliente IN UNNEST(c.scope_values))
    OR (c.scope = 'vendor'   AND v.assigned_vendor   IN UNNEST(c.scope_values))
),
agg AS (
  SELECT
    campaign_id,
    SUM(COALESCE(cantidad, 0))          AS realizado_qty,
    SUM(COALESCE(importe_linea_ars, 0)) AS realizado_ars,
    COUNT(*)                             AS lineas_facturadas
  FROM matched_lines
  GROUP BY campaign_id
)
SELECT
  c.campaign_id,
  c.name,
  c.familia,
  c.subfamilia,
  c.skus_count,
  c.target_type,
  c.target_amount,
  c.start_date,
  c.end_date,
  c.scope,
  c.scope_values_json,
  ARRAY_TO_STRING(c.scope_values, ', ') AS scope_values_str,
  c.created_by_email,
  c.created_at,
  c.archived,
  c.archived_at,
  COALESCE(agg.realizado_qty, 0)  AS realizado_qty,
  COALESCE(agg.realizado_ars, 0)  AS realizado_ars,
  COALESCE(agg.lineas_facturadas, 0) AS lineas_facturadas,
  CASE
    WHEN c.target_type = 'units' AND c.target_amount > 0
      THEN SAFE_DIVIDE(COALESCE(agg.realizado_qty, 0), c.target_amount) * 100
    WHEN c.target_type = 'money' AND c.target_amount > 0
      THEN SAFE_DIVIDE(COALESCE(agg.realizado_ars, 0), c.target_amount) * 100
    ELSE NULL
  END                                                                     AS pct_cumplimiento,
  DATE_DIFF(c.end_date, c.start_date, DAY) + 1                            AS dias_totales,
  GREATEST(
    DATE_DIFF(LEAST(CURRENT_DATE(), c.end_date), c.start_date, DAY) + 1,
    0
  )                                                                       AS dias_transcurridos,
  GREATEST(DATE_DIFF(c.end_date, CURRENT_DATE(), DAY), 0)                 AS dias_restantes,
  (CURRENT_DATE() BETWEEN c.start_date AND c.end_date AND NOT c.archived) AS activa
FROM c
LEFT JOIN agg USING (campaign_id);


-- ============================================================
-- View 15: v_campanias_evolucion_diaria  (2026-07-30, v367+)
-- ============================================================
-- 1 fila por campania × dia dentro del rango [start_date, end_date] donde hubo
-- ventas facturadas. Permite line chart en Power BI mostrando la curva
-- acumulada del cumplimiento dia a dia.
--
-- Metricas:
--   qty_dia         = SUM(cantidad) facturado ese dia para SKUs de la campania.
--   ars_dia         = SUM(importe_linea_ars) idem.
--   qty_acumulado   = SUM window (partition by campaign_id order by doc_date).
--   ars_acumulado   = idem para pesos.
--   pct_acumulado   = (acumulado / target) * 100 segun target_type.
--
-- Notas:
--   * Solo dias con al menos 1 factura matcheada (dias vacios NO se generan
--     — no queremos rows fantasmas para 60 dias del rango si solo hubo
--     ventas en 5. Power BI puede rellenar con axis continua si hace falta).
--   * Mismos filtros de scope que v_campanias_progreso.
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_campanias_evolucion_diaria` AS
WITH c AS (
  SELECT
    campaign_id, name, target_type, target_amount,
    start_date, end_date, scope,
    ARRAY(SELECT JSON_EXTRACT_SCALAR(sku) FROM UNNEST(JSON_EXTRACT_ARRAY(skus_json)) sku) AS skus,
    ARRAY(SELECT JSON_EXTRACT_SCALAR(v)   FROM UNNEST(JSON_EXTRACT_ARRAY(scope_values_json)) v) AS scope_values
  FROM `app-vendedores-shimano.shimano_app.campaigns_raw`
),
lines_per_day AS (
  SELECT
    c.campaign_id,
    c.name,
    c.target_type,
    c.target_amount,
    v.doc_date,
    SUM(COALESCE(v.cantidad, 0))          AS qty_dia,
    SUM(COALESCE(v.importe_linea_ars, 0)) AS ars_dia
  FROM c
  JOIN `app-vendedores-shimano.shimano_app.v_ventas_lineas` v
    ON v.item_code IN UNNEST(c.skus)
   AND v.doc_date BETWEEN c.start_date AND c.end_date
  WHERE
    c.scope = 'all'
    OR (c.scope = 'province' AND v.provincia_cliente IN UNNEST(c.scope_values))
    OR (c.scope = 'vendor'   AND v.assigned_vendor   IN UNNEST(c.scope_values))
  GROUP BY c.campaign_id, c.name, c.target_type, c.target_amount, v.doc_date
)
SELECT
  campaign_id,
  name,
  target_type,
  target_amount,
  doc_date,
  qty_dia,
  ars_dia,
  SUM(qty_dia) OVER (PARTITION BY campaign_id ORDER BY doc_date) AS qty_acumulado,
  SUM(ars_dia) OVER (PARTITION BY campaign_id ORDER BY doc_date) AS ars_acumulado,
  CASE
    WHEN target_type = 'units' AND target_amount > 0
      THEN SAFE_DIVIDE(SUM(qty_dia) OVER (PARTITION BY campaign_id ORDER BY doc_date), target_amount) * 100
    WHEN target_type = 'money' AND target_amount > 0
      THEN SAFE_DIVIDE(SUM(ars_dia) OVER (PARTITION BY campaign_id ORDER BY doc_date), target_amount) * 100
    ELSE NULL
  END AS pct_acumulado
FROM lines_per_day
ORDER BY campaign_id, doc_date;


-- ============================================================
-- View 16: v_campanias_ventas_detalle  (2026-07-30, v367+)
-- ============================================================
-- Granularidad DETALLE: 1 fila por (campania x linea de factura SAP).
-- SIN agregacion. Preserva todas las dimensiones para armar en Power BI
-- matrices tipo:
--   Filas:    campaign_name > assigned_vendor > card_name > item_code
--   Columnas: (nada) o mes
--   Valores:  SUM(cantidad), SUM(importe_linea_ars)
--
-- Motivacion: v_campanias_progreso ya viene GROUP BY campaign_id, entonces
-- perdio card_name, item_code, assigned_vendor. Para responder "quien le
-- vendio que a quien dentro de la campania X" hace falta esta vista de
-- detalle en la misma tabla (sino Power BI tira InvalidUnconstrainedJoin
-- por falta de relacion entre v_campanias_progreso y v_ventas_lineas).
--
-- Mismos filtros de scope que las otras 2 vistas (all/province/vendor).
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_campanias_ventas_detalle` AS
WITH c AS (
  SELECT
    campaign_id, name AS campaign_name, familia AS campaign_familia,
    subfamilia AS campaign_subfamilia, target_type, target_amount,
    start_date, end_date, scope,
    ARRAY(SELECT JSON_EXTRACT_SCALAR(sku) FROM UNNEST(JSON_EXTRACT_ARRAY(skus_json)) sku) AS skus,
    ARRAY(SELECT JSON_EXTRACT_SCALAR(v)   FROM UNNEST(JSON_EXTRACT_ARRAY(scope_values_json)) v) AS scope_values
  FROM `app-vendedores-shimano.shimano_app.campaigns_raw`
)
SELECT
  c.campaign_id,
  c.campaign_name,
  c.campaign_familia,
  c.campaign_subfamilia,
  c.target_type,
  c.target_amount,
  c.start_date                                                          AS campaign_start_date,
  c.end_date                                                            AS campaign_end_date,
  c.scope,
  ARRAY_TO_STRING(c.scope_values, ', ')                                 AS scope_values_str,
  -- Contexto de la factura
  v.doc_entry,
  v.doc_num,
  v.doc_date,
  v.anio,
  v.mes,
  -- Cliente
  v.card_code,
  v.card_name,
  v.provincia_cliente,
  -- SKU vendido (item de la campania)
  v.item_code,
  v.descripcion_linea,
  v.warehouse_code,
  -- Categorizacion del catalogo (item_name_catalogo con parche encoding, familia/subfamilia enriquecidas)
  v.item_name_catalogo,
  v.familia,
  v.subfamilia,
  v.is_pesca,
  -- Vendedor
  v.assigned_vendor,
  v.sales_person_code,
  -- Metricas
  v.cantidad,
  v.precio_unitario,
  v.importe_linea_ars,
  v.cobrado_prorrateado_ars,
  v.deuda_prorrateada_ars
FROM c
JOIN `app-vendedores-shimano.shimano_app.v_ventas_lineas` v
  ON v.item_code IN UNNEST(c.skus)
 AND v.doc_date BETWEEN c.start_date AND c.end_date
WHERE
  c.scope = 'all'
  OR (c.scope = 'province' AND v.provincia_cliente IN UNNEST(c.scope_values))
  OR (c.scope = 'vendor'   AND v.assigned_vendor   IN UNNEST(c.scope_values));

-- ============================================================
-- V_LEADS_VS_CLIENTES_POR_VENDEDOR
-- ============================================================
-- Universo: colección `client_applications` de Firestore, docs con
-- status='approved' (los pending_approval / rejected / draft se excluyen).
--
-- Segmenta cada alta en 2 categorías mutuamente excluyentes:
--   * clientes_sap: tienen cardCodeSap NO nulo/vacío -> ya cerrados en SAP.
--   * leads: manualSapPending=true SIN cardCodeSap -> provisorios de Alta
--     Rápida que Admin todavía no cargó a SAP. Es la definición del KPI
--     "LEADS" del sidebar de la app (v386).
--
-- Métricas por assigned_vendor:
--   * clientes_sap, leads, total_universo (= clientes_sap + leads + otros)
--   * pct_conversion = clientes_sap / total_universo (0..1)
--
-- Notas:
--   * "otros" = altas approved sin cardCodeSap y sin manualSapPending
--     (docs viejos pre-v290 sin flag; muy pocos, quedan en el total
--     como referencia pero no se tocan).
--   * Altas huérfanas sin assignedVendor caen en el bucket "(SIN ASIGNAR)"
--     para que Admin las vea y las asigne (75 altas huérfanas a 2026-08-03).
--   * Docs de testing con assignedVendor tipo "ADMIN_<uid>" se filtran.
--   * snapshot_at devuelve CURRENT_TIMESTAMP() -> ayuda a distinguir en
--     Power BI cuándo se refreshó la vista.
--
-- Uso Power BI (TABLERO SAR): tarjetas KPI "LEADS" + "Clientes SAP" +
-- "% Conversión" en la hoja Desempeño-Pesca con slicer de vendedor.
-- Sin snapshot histórico todavía -> es la foto ACTUAL. Si se necesita
-- serie mes-a-mes, agregar tabla leads_snapshot_raw + vista de
-- evolución (ver §40 del README).
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_leads_vs_clientes_por_vendedor` AS
SELECT
  IFNULL(NULLIF(JSON_VALUE(data, '$.assignedVendor'), ''), '(SIN ASIGNAR)') AS assigned_vendor,
  COUNTIF(
    JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  ) AS clientes_sap,
  COUNTIF(
    JSON_VALUE(data, '$.manualSapPending') = 'true'
    AND (
      JSON_VALUE(data, '$.cardCodeSap') IS NULL
      OR JSON_VALUE(data, '$.cardCodeSap') = ''
    )
  ) AS leads,
  COUNT(*) AS total_universo,
  SAFE_DIVIDE(
    COUNTIF(
      JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
      AND JSON_VALUE(data, '$.cardCodeSap') != ''
    ),
    COUNT(*)
  ) AS pct_conversion,
  CURRENT_TIMESTAMP() AS snapshot_at
FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
WHERE JSON_VALUE(data, '$.status') = 'approved'
  AND (
    JSON_VALUE(data, '$.assignedVendor') IS NULL
    OR NOT STARTS_WITH(JSON_VALUE(data, '$.assignedVendor'), 'ADMIN_')
  )
GROUP BY assigned_vendor
ORDER BY total_universo DESC;


-- ============================================================
-- V_CONVERSION_LEADS_MENSUAL (2026-08-04)
-- ============================================================
-- Serie mensual de conversion LEAD -> CLIENTE EN SAP por vendedor.
-- Reconstruye la historia usando client_applications_raw_raw_changelog:
-- cada vez que cardCodeSap paso de vacio -> con valor cuenta 1 conversion,
-- y el timestamp del evento define en que mes cae.
--
-- Definicion "% conversion" (acordada con Mariano 2026-08-04):
--   pct_conversion_mes = conversiones_mes / stock_leads_inicio_mes
--   donde stock_leads_inicio_mes = LEADs (manualSapPending=true,
--   sin cardCodeSap) que existian en la ultima operacion previa al
--   arranque del mes M. Denominador NO incluye leads recibidos durante
--   el mes -> mide velocidad de procesamiento del backlog.
--
-- Nota importante: julio 2026 muestra stock_inicio=0 porque no hay
-- historia previa en el changelog (el sistema arranco ese mes).
-- Los meses siguientes (agosto en adelante) tienen datos completos.
--
-- El assigned_vendor viene del snapshot ACTUAL del cliente (latest).
-- Si un doc cambio de vendor a lo largo del tiempo, todas sus
-- conversiones se atribuyen al vendor actual. Simplificacion aceptada
-- porque cambios de vendor son raros.
--
-- Uso Power BI (TABLERO SAR): tabla + line chart en la hoja
-- Desempeno-Pesca:
--   * Eje X: mes
--   * Series: assigned_vendor
--   * Valor: conversiones_mes (barras) + pct_conversion_mes (linea)
-- Card individual "Conversion del mes" filtrable por vendor.
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_conversion_leads_mensual` AS
WITH events AS (
  SELECT
    document_id,
    timestamp,
    JSON_VALUE(data,     '$.cardCodeSap')       AS card_new,
    JSON_VALUE(old_data, '$.cardCodeSap')       AS card_old,
    JSON_VALUE(data,     '$.manualSapPending')  AS pending_new,
    JSON_VALUE(data,     '$.status')            AS status_new
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_changelog`
),
vendor_actual AS (
  SELECT
    document_id,
    IFNULL(NULLIF(JSON_VALUE(data, '$.assignedVendor'), ''), '(SIN ASIGNAR)') AS assigned_vendor
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.status') = 'approved'
    AND (JSON_VALUE(data, '$.assignedVendor') IS NULL
         OR NOT STARTS_WITH(JSON_VALUE(data, '$.assignedVendor'), 'ADMIN_'))
),
conversiones AS (
  SELECT
    DATE_TRUNC(DATE(e.timestamp), MONTH) AS mes,
    v.assigned_vendor,
    COUNT(*) AS conversiones_mes
  FROM events e
  INNER JOIN vendor_actual v USING(document_id)
  WHERE (e.card_old IS NULL OR e.card_old = '')
    AND e.card_new IS NOT NULL AND e.card_new != ''
  GROUP BY mes, v.assigned_vendor
),
meses AS (SELECT DISTINCT mes FROM conversiones),
vendor_x_mes AS (
  SELECT DISTINCT v.assigned_vendor, m.mes
  FROM vendor_actual v CROSS JOIN meses m
),
snapshot_ante_mes AS (
  SELECT
    vxm.mes,
    v.assigned_vendor,
    e.document_id,
    ARRAY_AGG(STRUCT(e.card_new, e.pending_new, e.status_new)
              ORDER BY e.timestamp DESC LIMIT 1)[OFFSET(0)] AS ultimo
  FROM vendor_x_mes vxm
  INNER JOIN vendor_actual v ON v.assigned_vendor = vxm.assigned_vendor
  INNER JOIN events e ON e.document_id = v.document_id
                      AND e.timestamp < TIMESTAMP(vxm.mes)
  GROUP BY vxm.mes, v.assigned_vendor, e.document_id
),
stock_inicio AS (
  SELECT mes, assigned_vendor,
    COUNTIF(ultimo.status_new = 'approved'
            AND ultimo.pending_new = 'true'
            AND (ultimo.card_new IS NULL OR ultimo.card_new = '')
    ) AS stock_leads_inicio
  FROM snapshot_ante_mes
  GROUP BY mes, assigned_vendor
)
SELECT
  vxm.mes,
  vxm.assigned_vendor,
  IFNULL(si.stock_leads_inicio, 0) AS stock_leads_inicio_mes,
  IFNULL(cv.conversiones_mes, 0)   AS conversiones_mes,
  SAFE_DIVIDE(cv.conversiones_mes, si.stock_leads_inicio) AS pct_conversion_mes
FROM vendor_x_mes vxm
LEFT JOIN stock_inicio si USING(mes, assigned_vendor)
LEFT JOIN conversiones cv USING(mes, assigned_vendor)
WHERE (cv.conversiones_mes > 0 OR si.stock_leads_inicio > 0)
ORDER BY vxm.mes DESC, cv.conversiones_mes DESC;


-- ============================================================
-- V_LEADS_CONTACTOS_MENSUAL (2026-08-04)
-- ============================================================
-- Seguimiento mes a mes de contactos a LEADs (feature v396 - 3 botones
-- ESTADO en el modal Alta SAP). Reconstruye la historia usando
-- client_applications_raw_raw_changelog: cada vez que un vendedor marca
-- un LEAD como "contactado_con_doc" o "contactado_sin_doc" queda un
-- evento con timestamp que define el mes.
--
-- Metricas por (mes, vendedor):
--   * leads_contactados_con_doc_mes = LEADs distintos marcados "envio doc" en M
--   * leads_contactados_sin_doc_mes = LEADs distintos marcados "sin doc" en M
--   * leads_contactados_total_mes   = LEADs distintos con al menos un contacto en M
--     (sin doble conteo si el vendedor toco ambos botones en el mismo lead)
--   * leads_convertidos_ever        = de los contactados en M, cuantos son
--     CLIENTE EN SAP hoy (acumulativo: aunque converten meses despues)
--   * pct_conversion_ever           = leads_convertidos_ever / leads_contactados_total_mes
--
-- Definicion "convertido ever" (acordada con Mariano 2026-08-04): mide el
-- rendimiento real de los contactos hechos en M, sin importar en que mes
-- terminaron convirtiendo. Sube con el tiempo. La alternativa "convertido
-- mismo mes" seria mas estricta pero mas volatil.
--
-- Los datos NO se pierden aunque el vendedor cambie de estado en meses
-- futuros: el changelog conserva TODOS los eventos historicamente. Si un
-- lead marcado "contactado_con_doc" en agosto luego cambia a
-- "contactado_sin_doc" en septiembre, se contabiliza en agosto Y en
-- septiembre (una vez por mes en el que hubo un contacto).
--
-- Vendor: se atribuye al assigned_vendor actual (del latest), mismo criterio
-- que v_conversion_leads_mensual. Cambios de vendor son raros.
--
-- Nota importante - retroactividad: v396 introdujo el campo leadEstado el
-- 2026-08-04. Antes de esa fecha no habia eventos en el changelog, la
-- vista arranca vacia. Los meses siguientes tienen datos completos a
-- medida que los vendedores marquen sus leads.
--
-- Uso Power BI (TABLERO SAR): tabla + line chart en la hoja Desempeno-Pesca:
--   * Eje X: mes
--   * Series: assigned_vendor
--   * Valor 1 (barras apiladas): con_doc + sin_doc
--   * Valor 2 (linea): pct_conversion_ever
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_leads_contactos_mensual` AS
WITH events AS (
  SELECT
    document_id,
    timestamp,
    JSON_VALUE(data, '$.leadEstado') AS estado_new
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_changelog`
),
vendor_actual AS (
  SELECT
    document_id,
    IFNULL(NULLIF(JSON_VALUE(data, '$.assignedVendor'), ''), '(SIN ASIGNAR)') AS assigned_vendor,
    JSON_VALUE(data, '$.cardCodeSap') AS card_actual
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.status') = 'approved'
    AND (JSON_VALUE(data, '$.assignedVendor') IS NULL
         OR NOT STARTS_WITH(JSON_VALUE(data, '$.assignedVendor'), 'ADMIN_'))
),
contactos AS (
  SELECT DISTINCT
    DATE_TRUNC(DATE(e.timestamp), MONTH) AS mes,
    e.document_id,
    e.estado_new AS tipo_contacto
  FROM events e
  WHERE e.estado_new IN ('contactado_con_doc', 'contactado_sin_doc')
),
contactos_con_vendor AS (
  SELECT c.mes, c.document_id, c.tipo_contacto, v.assigned_vendor,
    (v.card_actual IS NOT NULL AND v.card_actual != '') AS es_sap_hoy
  FROM contactos c
  INNER JOIN vendor_actual v USING(document_id)
),
por_mes_vendor AS (
  SELECT
    mes,
    assigned_vendor,
    COUNT(DISTINCT IF(tipo_contacto='contactado_con_doc', document_id, NULL)) AS leads_contactados_con_doc_mes,
    COUNT(DISTINCT IF(tipo_contacto='contactado_sin_doc', document_id, NULL)) AS leads_contactados_sin_doc_mes,
    COUNT(DISTINCT document_id) AS leads_contactados_total_mes,
    COUNT(DISTINCT IF(es_sap_hoy, document_id, NULL)) AS leads_convertidos_ever
  FROM contactos_con_vendor
  GROUP BY mes, assigned_vendor
)
SELECT
  mes,
  assigned_vendor,
  leads_contactados_con_doc_mes,
  leads_contactados_sin_doc_mes,
  leads_contactados_total_mes,
  leads_convertidos_ever,
  SAFE_DIVIDE(leads_convertidos_ever, leads_contactados_total_mes) AS pct_conversion_ever
FROM por_mes_vendor
ORDER BY mes DESC, leads_contactados_total_mes DESC;


-- ============================================================
-- V_LEADS_SNAPSHOT_FIN_MES (2026-08-04)
-- ============================================================
-- Serie mensual del ESTADO ABSOLUTO de LEADs + Clientes SAP por vendedor
-- al cierre de cada mes. Complementa v_conversion_leads_mensual y
-- v_leads_contactos_mensual: mientras esas miden flujo (conversiones,
-- contactos), esta mide el STOCK acumulado al fin de cada mes calendario.
--
-- Metricas por (mes, vendedor), con `mes` = ultimo dia del mes calendario:
--   * leads          = LEADs pendientes al cierre (manualSapPending=true,
--                      sin cardCodeSap, status=approved)
--   * clientes_sap   = clientes con cardCodeSap al cierre (status=approved)
--   * total          = leads + clientes_sap
--   * pct_conversion = clientes_sap / total
--
-- Reconstruccion desde el changelog: para cada (mes, documento), se toma
-- el ULTIMO snapshot del documento con timestamp < 1er dia del mes M+1.
-- Con eso se sabe como estaba cada lead al cierre. Los meses ya cerrados
-- quedan CONGELADOS: septiembre no cambia aunque en octubre convertan
-- mas leads.
--
-- El mes en curso muestra la foto VIVA (va cambiando dia a dia hasta que
-- termine el mes). Recien el 1er dia del mes siguiente queda congelada.
--
-- Vendor: se atribuye al assigned_vendor actual (del latest), simplificacion
-- consistente con las otras vistas de leads. Cambios de vendor son raros.
--
-- Retroactividad: los meses anteriores al arranque del sistema (jul 2026)
-- pueden tener datos parciales porque el changelog no tiene historia
-- previa. Desde agosto 2026 en adelante los snapshots son exactos.
--
-- Uso Power BI (TABLERO SAR): tabla simple pedida por Mariano para armar
-- la vista "LEADS por vendedor con historia mensual":
--   Columnas: mes | assigned_vendor | leads | clientes_sap | total | pct_conversion
--   Slicer: assigned_vendor + mes (opcional)
--   Formato: pct_conversion como % 0 decimales.
--
-- Snapshot 2026-08-04:
--   * julio 2026 congelado (ejemplo Gonzalo 10 leads / 44 SAP / 81%).
--   * agosto 2026 vivo (Gonzalo 134 leads / 46 SAP / 26%, seguira cambiando).
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_leads_snapshot_fin_mes` AS
WITH events AS (
  SELECT
    document_id,
    timestamp,
    JSON_VALUE(data, '$.cardCodeSap')      AS card_new,
    JSON_VALUE(data, '$.manualSapPending') AS pending_new,
    JSON_VALUE(data, '$.status')           AS status_new
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_changelog`
),
vendor_actual AS (
  SELECT
    document_id,
    IFNULL(NULLIF(JSON_VALUE(data, '$.assignedVendor'), ''), '(SIN ASIGNAR)') AS assigned_vendor
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.status') = 'approved'
    AND (JSON_VALUE(data, '$.assignedVendor') IS NULL
         OR NOT STARTS_WITH(JSON_VALUE(data, '$.assignedVendor'), 'ADMIN_'))
),
rango_meses AS (
  SELECT MIN(DATE_TRUNC(DATE(timestamp), MONTH)) AS min_mes,
         DATE_TRUNC(CURRENT_DATE(), MONTH) AS max_mes
  FROM events
),
meses AS (
  SELECT mes
  FROM rango_meses, UNNEST(GENERATE_DATE_ARRAY(min_mes, max_mes, INTERVAL 1 MONTH)) AS mes
),
vendor_x_mes AS (
  SELECT v.document_id, v.assigned_vendor, m.mes
  FROM vendor_actual v CROSS JOIN meses m
),
snapshot_fin_mes AS (
  SELECT
    vxm.mes,
    vxm.assigned_vendor,
    vxm.document_id,
    ARRAY_AGG(STRUCT(e.card_new, e.pending_new, e.status_new)
              ORDER BY e.timestamp DESC LIMIT 1)[OFFSET(0)] AS ultimo
  FROM vendor_x_mes vxm
  INNER JOIN events e ON e.document_id = vxm.document_id
                     AND e.timestamp < TIMESTAMP(DATE_ADD(vxm.mes, INTERVAL 1 MONTH))
  GROUP BY vxm.mes, vxm.assigned_vendor, vxm.document_id
),
agregado AS (
  SELECT
    mes,
    assigned_vendor,
    COUNTIF(ultimo.status_new = 'approved'
            AND ultimo.pending_new = 'true'
            AND (ultimo.card_new IS NULL OR ultimo.card_new = '')
    ) AS leads,
    COUNTIF(ultimo.status_new = 'approved'
            AND ultimo.card_new IS NOT NULL
            AND ultimo.card_new != ''
    ) AS clientes_sap
  FROM snapshot_fin_mes
  GROUP BY mes, assigned_vendor
)
SELECT
  LAST_DAY(mes, MONTH) AS mes,
  assigned_vendor,
  leads,
  clientes_sap,
  leads + clientes_sap AS total,
  SAFE_DIVIDE(clientes_sap, leads + clientes_sap) AS pct_conversion
FROM agregado
WHERE (leads + clientes_sap) > 0
ORDER BY mes DESC, total DESC;


-- ============================================================
-- V_REMITOS_LINEAS
-- ============================================================
-- Fuente REMITIDO para Power BI (vs Facturado / Cobrado). Alineada 1:1
-- con v_ventas_lineas para que Power BI clone la card "Facturacion por
-- Vendedor" cambiando SOLO la vista fuente.
--
-- Regla hibrida MAX(delivery, invoice) — decidida el 2026-08-03 tras
-- confirmar por probe que en Shimano SAP coexisten 2 caminos comerciales:
--   * Camino A (frecuente, ej: SEBASTIAN SALES fact 18364, SO 35063):
--     SO -> Invoice directo, sin Delivery Note. El "remitido" no existe
--     como documento formal en SAP; usamos la fecha de factura como
--     fallback.
--   * Camino C (dominante en volumen): SO -> Delivery + Invoice paralelas.
--     Las 18k+ DeliveryNotes existen pero NO se linkean doc-a-doc con la
--     Invoice (BaseType=15 en solo 5 de 4.681 facturas). Se matchean con
--     el SO comun (Delivery.BaseEntry = Invoice.BaseEntry).
--
-- Estructura:
--   1. `deliveries` — TODAS las lineas de DeliveryNotes no canceladas.
--      fecha_remito = ODLN.DocDate.
--   2. `invoices_sin_delivery` — lineas de facturas que NO tienen match
--      en `deliveries` por (SO_DocEntry, SO_LineNum). Fallback:
--      fecha_remito = OINV.DocDate.
--   3. UNION ALL + LEFT JOINs con client_applications (assigned_vendor)
--      y v_sap_items_enriched (familia/subfamilia/is_pesca).
--
-- Uso Power BI (TABLERO SAR): nueva card "REMITIDO" en la hoja
-- Facturacion por Vendedor con `SUM(importe_linea_ars)` filtrado por mes
-- actual + slicer vendor. El % Cumplimiento del vendedor deberia
-- calcularse sobre esta vista, NO sobre v_ventas_lineas.
--
-- Volumen esperado (ventana 24 meses): ~5-8k rows (~15 MB BQ).
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_remitos_lineas` AS
WITH
cliente_app AS (
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(
      JSON_VALUE(data, '$.assignedVendor')
      IGNORE NULLS
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS assigned_vendor_app
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
),
items AS (
  -- v_sap_items_enriched no tiene columnas 'familia'/'subfamilia'/'is_pesca'
  -- directas; se derivan como en v_ventas_lineas: familia=familia_norm,
  -- subfamilia=fam, is_pesca=item_code IS NOT NULL (existe en sap_items_raw).
  SELECT
    item_code,
    familia_norm                 AS familia,
    subfamilia_norm              AS subfamilia,
    item_code IS NOT NULL        AS is_pesca
  FROM `app-vendedores-shimano.shimano_app.v_sap_items_enriched`
),
-- v388.1 (2026-08-04): sumas de LineTotal por doc para aplicar prorrateo
-- del descuento global de cabecera (total_discount). Mismo criterio que
-- v_ventas_lineas para mantener coherencia entre Facturado y Remitido.
sum_lines_deliveries AS (
  SELECT doc_entry, SUM(SAFE_CAST(JSON_VALUE(ln, '$.LineTotal') AS FLOAT64)) AS suma_lineas
  FROM `app-vendedores-shimano.shimano_app.sap_deliveries_raw`,
       UNNEST(JSON_QUERY_ARRAY(lines_json)) AS ln
  WHERE cancelled = 'tNO'
  GROUP BY doc_entry
),
sum_lines_returns AS (
  SELECT doc_entry, SUM(SAFE_CAST(JSON_VALUE(ln, '$.LineTotal') AS FLOAT64)) AS suma_lineas
  FROM `app-vendedores-shimano.shimano_app.sap_returns_raw`,
       UNNEST(JSON_QUERY_ARRAY(lines_json)) AS ln
  WHERE cancelled = 'tNO'
  GROUP BY doc_entry
),
sum_lines_invoices AS (
  SELECT doc_entry, SUM(SAFE_CAST(JSON_VALUE(ln, '$.LineTotal') AS FLOAT64)) AS suma_lineas
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw`,
       UNNEST(JSON_QUERY_ARRAY(lines_json)) AS ln
  WHERE cancelled = 'tNO'
  GROUP BY doc_entry
),
deliveries AS (
  SELECT
    'DELIVERY' AS source,
    d.doc_entry                                                       AS remito_doc_entry,
    d.doc_num                                                         AS remito_doc_num,
    d.doc_date,
    EXTRACT(YEAR  FROM d.doc_date)                                    AS anio,
    EXTRACT(MONTH FROM d.doc_date)                                    AS mes,
    d.card_code,
    d.card_name,
    d.sales_person_code,
    d.doc_currency,
    d.doc_rate,
    SAFE_CAST(JSON_VALUE(ln, '$.LineNum')    AS INT64)                AS line_num,
    JSON_VALUE(ln, '$.ItemCode')                                      AS item_code,
    JSON_VALUE(ln, '$.Dscription')                                    AS descripcion_linea,
    SAFE_CAST(JSON_VALUE(ln, '$.Quantity')   AS FLOAT64)              AS cantidad,
    -- v388.1 (2026-08-04): importe NETO post-descuento global cabecera.
    SAFE_CAST(JSON_VALUE(ln, '$.LineTotal')  AS FLOAT64)
      * (1 - SAFE_DIVIDE(COALESCE(d.total_discount, 0), NULLIF(sld.suma_lineas, 0)))
                                                                      AS importe_linea_ars,
    SAFE_CAST(JSON_VALUE(ln, '$.BaseType')   AS INT64)                AS base_type,
    SAFE_CAST(JSON_VALUE(ln, '$.BaseEntry')  AS INT64)                AS base_entry,
    SAFE_CAST(JSON_VALUE(ln, '$.BaseLine')   AS INT64)                AS base_line
  FROM `app-vendedores-shimano.shimano_app.sap_deliveries_raw` d,
       UNNEST(JSON_QUERY_ARRAY(d.lines_json)) AS ln
  LEFT JOIN sum_lines_deliveries sld ON sld.doc_entry = d.doc_entry
  WHERE d.cancelled = 'tNO'
  UNION ALL
  SELECT
    'RETURN' AS source,
    r.doc_entry                                                       AS remito_doc_entry,
    r.doc_num                                                         AS remito_doc_num,
    r.doc_date,
    EXTRACT(YEAR  FROM r.doc_date)                                    AS anio,
    EXTRACT(MONTH FROM r.doc_date)                                    AS mes,
    r.card_code,
    r.card_name,
    r.sales_person_code,
    r.doc_currency,
    r.doc_rate,
    SAFE_CAST(JSON_VALUE(ln, '$.LineNum')    AS INT64)                AS line_num,
    JSON_VALUE(ln, '$.ItemCode')                                      AS item_code,
    JSON_VALUE(ln, '$.Dscription')                                    AS descripcion_linea,
    -- Cantidad e importe con sign=-1 para restar del total.
    SAFE_CAST(JSON_VALUE(ln, '$.Quantity')   AS FLOAT64) * -1         AS cantidad,
    -- v388.1: importe NETO post-descuento con sign=-1.
    SAFE_CAST(JSON_VALUE(ln, '$.LineTotal')  AS FLOAT64) * -1
      * (1 - SAFE_DIVIDE(COALESCE(r.total_discount, 0), NULLIF(slr.suma_lineas, 0)))
                                                                      AS importe_linea_ars,
    SAFE_CAST(JSON_VALUE(ln, '$.BaseType')   AS INT64)                AS base_type,
    SAFE_CAST(JSON_VALUE(ln, '$.BaseEntry')  AS INT64)                AS base_entry,
    SAFE_CAST(JSON_VALUE(ln, '$.BaseLine')   AS INT64)                AS base_line
  FROM `app-vendedores-shimano.shimano_app.sap_returns_raw` r,
       UNNEST(JSON_QUERY_ARRAY(r.lines_json)) AS ln
  LEFT JOIN sum_lines_returns slr ON slr.doc_entry = r.doc_entry
  WHERE r.cancelled = 'tNO'
),
invoices_sin_delivery AS (
  SELECT
    'INVOICE_NO_DELIVERY' AS source,
    i.doc_entry                                                       AS remito_doc_entry,
    i.doc_num                                                         AS remito_doc_num,
    i.doc_date,
    EXTRACT(YEAR  FROM i.doc_date)                                    AS anio,
    EXTRACT(MONTH FROM i.doc_date)                                    AS mes,
    i.card_code,
    i.card_name,
    i.sales_person_code,
    i.doc_currency,
    i.doc_rate,
    SAFE_CAST(JSON_VALUE(ln, '$.LineNum')    AS INT64)                AS line_num,
    JSON_VALUE(ln, '$.ItemCode')                                      AS item_code,
    JSON_VALUE(ln, '$.Dscription')                                    AS descripcion_linea,
    SAFE_CAST(JSON_VALUE(ln, '$.Quantity')   AS FLOAT64)              AS cantidad,
    -- v388.1: importe NETO post-descuento global de cabecera.
    SAFE_CAST(JSON_VALUE(ln, '$.LineTotal')  AS FLOAT64)
      * (1 - SAFE_DIVIDE(COALESCE(i.total_discount, 0), NULLIF(sli.suma_lineas, 0)))
                                                                      AS importe_linea_ars,
    17                                                                AS base_type,
    SAFE_CAST(JSON_VALUE(ln, '$.BaseEntry')  AS INT64)                AS base_entry,
    SAFE_CAST(JSON_VALUE(ln, '$.BaseLine')   AS INT64)                AS base_line
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw` i,
       UNNEST(JSON_QUERY_ARRAY(i.lines_json)) AS ln
  LEFT JOIN sum_lines_invoices sli ON sli.doc_entry = i.doc_entry
  WHERE i.cancelled = 'tNO'
    AND JSON_VALUE(ln, '$.BaseType') = '17'    -- solo lineas que vienen de SO
    -- v386.3 (2026-08-04) MATCH DETERMINISTA CONFIRMADO POR SANTI (SEIDOR):
    -- En Shimano el flujo real es SO -> Invoice -> Delivery (94% de casos,
    -- 4478 de 4743 deliveries en 12 meses). Las lineas del Delivery tienen
    -- BaseType=13 (A/R Invoice) + BaseEntry=Invoice.DocEntry, no SO como
    -- yo asumia. Reemplaza la heuristica ±10 dias de v386.1.
    AND NOT EXISTS (
      SELECT 1
      FROM deliveries d
      WHERE d.source = 'DELIVERY'
        AND d.base_type = 13
        AND d.base_entry = i.doc_entry
    )
    -- Match secundario canonico (5%): flujo SO -> Delivery. Delivery
    -- apunta al mismo SO+line que la factura via BaseType=17.
    AND NOT EXISTS (
      SELECT 1
      FROM deliveries d
      WHERE d.source = 'DELIVERY'
        AND d.base_type = 17
        AND d.base_entry = SAFE_CAST(JSON_VALUE(ln, '$.BaseEntry') AS INT64)
        AND d.base_line  = SAFE_CAST(JSON_VALUE(ln, '$.BaseLine')  AS INT64)
    )
),
unioned AS (
  SELECT * FROM deliveries
  UNION ALL
  SELECT * FROM invoices_sin_delivery
)
SELECT
  u.source,
  u.remito_doc_entry,
  u.remito_doc_num,
  u.doc_date,
  u.anio,
  u.mes,
  u.card_code,
  u.card_name,
  u.item_code,
  u.descripcion_linea,
  u.cantidad,
  u.importe_linea_ars,
  it.is_pesca,
  it.familia,
  it.subfamilia,
  u.sales_person_code,
  CASE
    WHEN u.sales_person_code BETWEEN 50 AND 55 THEN u.sales_person_code
    ELSE NULL
  END                              AS `SlpCode Asignado`,
  ca.assigned_vendor_app           AS assigned_vendor,
  -- v386.3: base_type indica a que apunta el Delivery/Return/Invoice-fallback:
  --   13 = A/R Invoice (94% de deliveries Shimano — flujo SO->Invoice->Delivery)
  --   17 = Sales Order (5% de deliveries — flujo canonico SO->Delivery->Invoice)
  --   23 = Sales Quotation
  u.base_type,
  u.base_entry,
  u.base_line,
  u.doc_currency,
  u.doc_rate
FROM unioned u
LEFT JOIN items       it ON it.item_code = u.item_code
LEFT JOIN cliente_app ca ON ca.card_code = u.card_code;

-- ============================================================
-- V_OFERTAS_LINEAS
-- ============================================================
-- Total de Ofertas de Venta (Sales Quotations) — lo que se pidio
-- originalmente, sin importar si hubo stock o no. Alineada 1:1 con
-- v_ventas_lineas y v_remitos_lineas.
--
-- Uso Power BI: card "TOTAL" que muestre cuanto hubiese sido la
-- facturacion si Shimano tenia todo el stock pedido. Permite calcular
-- oportunidad perdida (Ofertas - Facturado) por falta de stock.
--
-- Filtros: cancelled='tNO' (excluye SQs canceladas por Admin/rechazadas).
-- Prorrateo total_discount de cabecera (mismo criterio v388.1).
-- Ventana: 24 meses (misma que sap_quotations_raw).
--
-- Snapshot julio 2026 pesca: $557.42M en 72 ofertas
-- vs Facturado $254.79M = ~$302M no convertidos por stock/rechazo.
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_ofertas_lineas` AS
WITH
cliente_app AS (
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(JSON_VALUE(data, '$.assignedVendor') IGNORE NULLS ORDER BY document_id LIMIT 1)[SAFE_OFFSET(0)] AS assigned_vendor_app
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
),
items AS (
  SELECT item_code, familia_norm AS familia, subfamilia_norm              AS subfamilia, item_code IS NOT NULL AS is_pesca
  FROM `app-vendedores-shimano.shimano_app.v_sap_items_enriched`
),
sum_lines_sq AS (
  SELECT doc_entry, SUM(SAFE_CAST(JSON_VALUE(ln, '$.LineTotal') AS FLOAT64)) AS suma_lineas
  FROM `app-vendedores-shimano.shimano_app.sap_quotations_raw`, UNNEST(JSON_QUERY_ARRAY(lines_json)) AS ln
  WHERE cancelled = 'tNO'
  GROUP BY doc_entry
),
-- Dedupe SQ identicas (2026-08-04): mismo card_code + mismo hash de
-- (item_code+cantidad ordenados) + mismo año-mes calendario. Los vendedores
-- a veces recargan el mismo pedido varias veces cuando SAP no confirma stock,
-- creando SQ duplicadas que inflan el TOTAL. Ejemplo: SANTIAGO ESTEBAN tenia
-- 3 SQ identicas de RICARDO BLANCO GOITIA en julio (25797/25827/25879, 67
-- lineas c/u, mismo importe) que inflaban su total de \$31M a \$68M.
-- Regla: para cada (card_code, año, mes, lines_hash) mantener solo el
-- doc_entry MAS RECIENTE (asumimos que la ultima carga es la version vigente).
-- Preservamos pedidos recurrentes legitimos entre meses porque particionamos
-- por año+mes calendario.
sq_fingerprint AS (
  SELECT
    sq.doc_entry, sq.card_code,
    EXTRACT(YEAR FROM sq.doc_date) AS anio,
    EXTRACT(MONTH FROM sq.doc_date) AS mes,
    FARM_FINGERPRINT(STRING_AGG(
      JSON_VALUE(ln, '$.ItemCode') || '|' || CAST(SAFE_CAST(JSON_VALUE(ln, '$.Quantity') AS FLOAT64) AS STRING),
      ',' ORDER BY JSON_VALUE(ln, '$.ItemCode'), SAFE_CAST(JSON_VALUE(ln, '$.Quantity') AS FLOAT64)
    )) AS lines_hash
  FROM `app-vendedores-shimano.shimano_app.sap_quotations_raw` sq,
       UNNEST(JSON_QUERY_ARRAY(sq.lines_json)) AS ln
  WHERE sq.cancelled = 'tNO'
  GROUP BY sq.doc_entry, sq.card_code, sq.doc_date
),
sq_ranked AS (
  SELECT doc_entry,
    ROW_NUMBER() OVER (PARTITION BY card_code, anio, mes, lines_hash ORDER BY doc_entry DESC) AS rank_dup
  FROM sq_fingerprint
),
sq_canonical AS (
  SELECT doc_entry FROM sq_ranked WHERE rank_dup = 1
)
SELECT
  sq.doc_entry,
  sq.doc_num,
  sq.doc_date,
  EXTRACT(YEAR FROM sq.doc_date) AS anio,
  EXTRACT(MONTH FROM sq.doc_date) AS mes,
  sq.card_code,
  sq.card_name,
  sq.sales_person_code,
  JSON_VALUE(line, '$.ItemCode') AS item_code,
  JSON_VALUE(line, '$.Dscription') AS descripcion_linea,
  SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64) AS cantidad,
  SAFE_CAST(JSON_VALUE(line, '$.Price') AS FLOAT64) AS precio_unitario,
  SAFE_CAST(JSON_VALUE(line, '$.LineTotal') AS FLOAT64)
    * (1 - SAFE_DIVIDE(COALESCE(sq.total_discount, 0), NULLIF(slp.suma_lineas, 0))) AS importe_linea_ars,
  it.familia,
  it.subfamilia,
  it.is_pesca,
  sq.doc_currency,
  sq.doc_rate,
  sq.document_status,
  CASE WHEN sq.sales_person_code BETWEEN 50 AND 55 THEN sq.sales_person_code ELSE NULL END AS `SlpCode Asignado`,
  ca.assigned_vendor_app AS assigned_vendor,
  sq._sync_timestamp
FROM `app-vendedores-shimano.shimano_app.sap_quotations_raw` sq,
     UNNEST(JSON_EXTRACT_ARRAY(sq.lines_json)) AS line
INNER JOIN sq_canonical sc ON sc.doc_entry = sq.doc_entry
LEFT JOIN sum_lines_sq slp ON slp.doc_entry = sq.doc_entry
LEFT JOIN items it ON it.item_code = JSON_VALUE(line, '$.ItemCode')
LEFT JOIN cliente_app ca ON ca.card_code = sq.card_code
WHERE COALESCE(sq.cancelled, 'tNO') = 'tNO';


-- ============================================================
-- V_LEADS_DETALLE (2026-08-13)
-- ============================================================
-- 1 fila POR SOCIO (LEAD o CLIENTE_SAP), con provincia+localidad para
-- pintar el mapa de Argentina en Power BI (verde = todos SAP en la
-- localidad, amarillo = al menos 1 LEAD).
--
-- Fuente: client_applications_raw_raw_latest (Firestore -> BQ). Es la
-- MISMA fuente que ya usan v_leads_snapshot_fin_mes y
-- v_leads_vs_clientes_por_vendedor, por lo que la reconciliacion cierra
-- por construccion.
--
-- Nota importante (por que NO se puede sacar de OCRD / sap_bp_raw):
--   Los LEADs no viven en el maestro SAP OCRD (nunca facturaron). Viven
--   solo en la coleccion Firestore client_applications (que se sync a
--   BQ como client_applications_raw_raw_latest). Ademas sap_bp_raw.state
--   esta NULL en el sync actual - la geografia solo esta en el JSON de
--   Firestore ($.provincia + $.localidad).
--
-- Clasificacion (IDENTICA a v_leads_vs_clientes_por_vendedor):
--   status='approved' AND assignedVendor NOT LIKE 'ADMIN_%'  (baseline)
--   CLIENTE_SAP: cardCodeSap IS NOT NULL AND cardCodeSap != ''
--   LEAD:        manualSapPending = 'true'
--                AND (cardCodeSap IS NULL OR cardCodeSap = '')
--   OTRO:        el resto (docs viejos pre-v290 sin flag) -> se descartan
--                por WHERE tipo IN ('CLIENTE_SAP','LEAD').
--
-- Normalizacion provincia (canonizada igual que v_ventas_lineas.provincia_cliente
-- y dim_Region_Geo del modelo PBI):
--   CIUDAD AUTÓNOMA DE BUENOS AIRES / CAPITAL FEDERAL / CIUDAD DE BUENOS AIRES -> CABA
--   CÓRDOBA -> CORDOBA
--   ENTRE RÍOS -> ENTRE RIOS
--   TUCUMÁN -> TUCUMAN
--   RÍO NEGRO -> RIO NEGRO
--   NEUQUÉN  -> NEUQUEN
--   '(SIN PROVINCIA)' / '' -> NULL
--   resto: UPPER(TRIM(x))
--
-- Columnas:
--   card_code        -> cardCodeSap si es CLIENTE_SAP; sino 'LEAD_<document_id>'
--                       para que sea unico y no colisione con codes SAP.
--   card_name        -> fantasia si esta, sino comercio (razon social).
--   tipo             -> 'LEAD' | 'CLIENTE_SAP'
--   provincia        -> normalizada como arriba.
--   localidad        -> localidadFinal (asignada por admin/vendedor al aprobar)
--                       con fallback a localidad (la que puso el que cargo el
--                       alta). NULL si ninguna esta cargada.
--   assigned_vendor  -> assignedVendor de la app; '(SIN ASIGNAR)' si vacio.
--
-- v2 (2026-08-13): agrego departamento + prov_depto via JOIN con la tabla
-- geo_localidad_departamento (construida por
-- scripts/build_geo_localidad_departamento.py cruzando Georef del Estado
-- + TopoJSON de 525 deptos). Permite pintar mapa por departamento en PBI.
--
-- Uso Power BI (TABLERO SAR):
--   1) Relacion N:1 con topo_departamentos por prov_depto (o dim_Region_Geo
--      si ya cruzas por prov_depto en el modelo).
--   2) Medida para pintar el mapa por departamento:
--        [Color Depto] =
--          VAR nLeads = CALCULATE(COUNTROWS(v_leads_detalle), tipo="LEAD")
--          RETURN IF(nLeads > 0, "AMARILLO", "VERDE")
--      Aplicar sobre visual mapa (custom color por medida).
--   3) Reconciliacion (obligatoria antes de dar por bueno):
--        Ver bigquery/reconciliacion_leads_detalle.sql.
--
-- NORMALIZACION LOCALIDAD (matchear con geo_localidad_departamento):
--   UPPER(strip_accents(TRIM(localidad))) sobre localidadFinal ?? localidad.
--   Match exacto por (provincia_norm, localidad_norm). Sin match -> depto NULL.
--
-- Cobertura esperada: la tabla geo_localidad_departamento matchea 99.8%
-- de las 4037 localidades de Georef contra el vocabulario del TopoJSON.
-- Los residuales (LEZAMA, GENERAL JUAN FACUNDO QUIROGA, etc.) son deptos
-- nuevos post-TopoJSON o zonas sin representacion cartografica (Antartida).
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_leads_detalle` AS
WITH base AS (
  SELECT
    document_id,
    NULLIF(JSON_VALUE(data, '$.cardCodeSap'), '')       AS card_code_sap,
    COALESCE(
      NULLIF(JSON_VALUE(data, '$.fantasia'), ''),
      NULLIF(JSON_VALUE(data, '$.comercio'), '')
    )                                                    AS card_name,
    JSON_VALUE(data, '$.status')                        AS status,
    JSON_VALUE(data, '$.manualSapPending')              AS manual_sap_pending,
    UPPER(TRIM(JSON_VALUE(data, '$.provincia')))        AS provincia_raw,
    JSON_VALUE(data, '$.localidadFinal')                AS localidad_final,
    JSON_VALUE(data, '$.localidad')                     AS localidad_libre,
    IFNULL(NULLIF(JSON_VALUE(data, '$.assignedVendor'), ''), '(SIN ASIGNAR)')
                                                        AS assigned_vendor
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.status') = 'approved'
    AND (JSON_VALUE(data, '$.assignedVendor') IS NULL
         OR NOT STARTS_WITH(JSON_VALUE(data, '$.assignedVendor'), 'ADMIN_'))
),
clasificado AS (
  SELECT
    COALESCE(card_code_sap, CONCAT('LEAD_', document_id)) AS card_code,
    card_name,
    CASE
      WHEN card_code_sap IS NOT NULL AND card_code_sap != ''            THEN 'CLIENTE_SAP'
      WHEN manual_sap_pending = 'true'
           AND (card_code_sap IS NULL OR card_code_sap = '')            THEN 'LEAD'
      ELSE 'OTRO'
    END AS tipo,
    CASE
      WHEN provincia_raw IN ('CIUDAD AUTÓNOMA DE BUENOS AIRES',
                             'CAPITAL FEDERAL',
                             'CIUDAD DE BUENOS AIRES')                  THEN 'CABA'
      -- v512 (2026-08-13): fix provincia mal cargada como codigo INDEC.
      -- '2' o '02' -> CABA (permite que MONSERRAT resuelva a COMUNA 1
      -- via alias del script build_geo_localidad_departamento.py).
      WHEN provincia_raw IN ('2', '02')                                 THEN 'CABA'
      WHEN provincia_raw = 'CÓRDOBA'                                    THEN 'CORDOBA'
      WHEN provincia_raw = 'ENTRE RÍOS'                                 THEN 'ENTRE RIOS'
      WHEN provincia_raw = 'TUCUMÁN'                                    THEN 'TUCUMAN'
      WHEN provincia_raw = 'RÍO NEGRO'                                  THEN 'RIO NEGRO'
      WHEN provincia_raw = 'NEUQUÉN'                                    THEN 'NEUQUEN'
      WHEN provincia_raw IN ('(SIN PROVINCIA)', '')                     THEN NULL
      ELSE provincia_raw
    END AS provincia,
    NULLIF(TRIM(COALESCE(localidad_final, localidad_libre)), '')        AS localidad,
    assigned_vendor
  FROM base
),
-- v2/v513: normalizar localidad + provincia para JOIN con geo_localidad_departamento.
-- MISMA transformacion que scripts/build_geo_localidad_departamento.py:
--   1. UPPER + strip accents (NFD + \p{Mn})
--   2. drop puntos, parentesis, guiones (-> espacio)
--   3. colapsar espacios
--   4. expandir abreviaturas: GRAL/CNEL/CMTE/GDOR/PTO/CD/CAP
-- Sin este pipeline "SAN FRANCISCO SOLANO (QUILMES)" o "Cmte. Piedrabuena"
-- nunca matchean con la tabla alias.
con_geo AS (
  SELECT
    c.card_code, c.card_name, c.tipo,
    c.provincia, c.localidad, c.assigned_vendor,
    REGEXP_REPLACE(
      REGEXP_REPLACE(NORMALIZE(UPPER(c.provincia), NFD), r'\p{Mn}', ''),
      r'\s+', ' '
    )                                                                    AS provincia_norm,
    -- Localidad: strip accents + drop puntos/parentesis/guiones + colapsar
    -- espacios + expandir GRAL/CNEL/CMTE/GDOR/PTO/CD/CAP.
    TRIM(
      REGEXP_REPLACE(
        REGEXP_REPLACE(
          REGEXP_REPLACE(
            REGEXP_REPLACE(
              REGEXP_REPLACE(
                REGEXP_REPLACE(
                  REGEXP_REPLACE(
                    REGEXP_REPLACE(
                      REGEXP_REPLACE(
                        REGEXP_REPLACE(NORMALIZE(UPPER(c.localidad), NFD), r'[.()\-]', ' '),
                        r'\p{Mn}', ''
                      ),
                      r'\s+', ' '
                    ),
                    r'\bGRAL\b', 'GENERAL'
                  ),
                  r'\bCNEL\b', 'CORONEL'
                ),
                r'\bCMTE\b', 'COMANDANTE'
              ),
              r'\bGDOR\b', 'GOBERNADOR'
            ),
            r'\bPTO\b', 'PUERTO'
          ),
          r'\bCD\b', 'CIUDAD'
        ),
        r'\bCAP\b', 'CAPITAN'
      )
    )                                                                   AS localidad_norm
  FROM clasificado c
  WHERE c.tipo IN ('CLIENTE_SAP', 'LEAD')
),
enriched AS (
  SELECT
    g.card_code, g.card_name, g.tipo,
    g.provincia, g.localidad, g.assigned_vendor,
    gld.departamento_topo AS departamento,
    gld.prov_depto        AS prov_depto
  FROM con_geo g
  LEFT JOIN `app-vendedores-shimano.shimano_app.geo_localidad_departamento` gld
    ON gld.provincia_norm = g.provincia_norm
   AND gld.localidad_norm = g.localidad_norm
),
-- v796 (2026-09-04, Mariano): override manual por card_code. LEFT JOIN
-- opcional con geo_overrides_clientes — si existe una fila para el
-- card_code, sus valores pisan provincia/departamento/localidad y se
-- recalcula prov_depto como override.provincia || ' | ' || override.departamento.
-- Objetivo: corregir clientes/leads que caen en blanco en el mapa del
-- tablero SAR pesca sin tocar SAP ni los forms de la app.
-- Ver bigquery/geo_overrides.sql para la lista de overrides + como
-- agregar mas.
-- El JOIN es LEFT y COALESCE — la vista sigue funcionando aunque la
-- tabla geo_overrides_clientes este vacia. NO afecta assigned_vendor,
-- asi que los totales por vendedor no cambian (solo se mueve la
-- ubicacion en el mapa).
enriched_with_override AS (
  SELECT
    e.card_code, e.card_name, e.tipo, e.assigned_vendor,
    COALESCE(ov.provincia,    e.provincia)    AS provincia,
    COALESCE(ov.localidad,    e.localidad)    AS localidad,
    COALESCE(ov.departamento, e.departamento) AS departamento,
    -- Cuando hay override, recalcular prov_depto con los valores nuevos.
    -- Cuando no hay override, mantener el prov_depto del JOIN con
    -- geo_localidad_departamento (puede ser null si no matcheo — el
    -- fallback CABA en `final` lo captura para provincia=CABA).
    CASE
      WHEN ov.card_code IS NOT NULL
        THEN CONCAT(ov.provincia, ' | ', ov.departamento)
      ELSE e.prov_depto
    END AS prov_depto
  FROM enriched e
  LEFT JOIN `app-vendedores-shimano.shimano_app.geo_overrides_clientes` ov
    ON ov.card_code = e.card_code
),
-- v512 (2026-08-13): fallback CABA. Si el socio tiene provincia=CABA
-- pero no matcheo una localidad conocida, asignamos COMUNA 1 como
-- placeholder porque la app no carga comuna. Sin este fallback los
-- CABA sin localidad quedaban sin pintar en el mapa.
final AS (
  SELECT
    card_code, card_name, tipo, provincia, localidad, assigned_vendor,
    CASE
      WHEN prov_depto IS NULL AND provincia = 'CABA' THEN 'COMUNA 1'
      ELSE departamento
    END AS departamento,
    CASE
      WHEN prov_depto IS NULL AND provincia = 'CABA'
        THEN 'CIUDAD AUTONOMA DE BUENOS AIRES | COMUNA 1'
      ELSE prov_depto
    END AS prov_depto
  FROM enriched_with_override
)
SELECT
  card_code,
  card_name,
  tipo,
  provincia,
  localidad,
  departamento,
  prov_depto,
  assigned_vendor
FROM final;


-- ============================================================
-- View: v_sync_health
-- ============================================================
-- v757+ (2026-08-31, Mariano pedido): expone timestamp del ultimo sync SAP y
-- calcula minutos desde el ultimo sync + status semaforico. Alimenta un card
-- en el TABLERO SAR para hacer explicito cuando la data esta stale.
--
-- Motivacion: el 2026-08-31 el sync SAP -> BQ se colgo ~4.5 horas (GH Actions
-- cron scheduler skipeo runs en el weekend). Mariano actualizo el tablero y
-- no vio facturas nuevas (ej. 18876 Battistoni facturada ese dia). Sin
-- indicador de "last sync" no era evidente que la data no estaba fresh.
--
-- Semaforo:
--   OK    (verde)   minutes_since_sync < 45
--   WARN  (amarillo) 45 <= minutes_since_sync < 120
--   STALE (rojo)    minutes_since_sync >= 120
-- Umbrales alineados con el cron cada 30 min: 45min = 1.5x del intervalo
-- (tolera 1 skip); 120min = 4x = ya requiere atencion.
--
-- Uso Power BI (TABLERO SAR):
--   - Nuevo card en la portada del tablero con:
--     "ULTIMA SYNC SAP: {last_sync_local} ({minutes_since_sync} min - {status})"
--   - Formato condicional del card: verde/amarillo/rojo por status.
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_sync_health` AS
WITH sync_ts_per_table AS (
  SELECT 'sap_invoices_raw'   AS table_name, MAX(_sync_timestamp) AS last_sync FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw`
  UNION ALL
  SELECT 'sap_credit_notes_raw',              MAX(_sync_timestamp) FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw`
  UNION ALL
  SELECT 'sap_quotations_raw',                MAX(_sync_timestamp) FROM `app-vendedores-shimano.shimano_app.sap_quotations_raw`
  UNION ALL
  SELECT 'sap_orders_raw',                    MAX(_sync_timestamp) FROM `app-vendedores-shimano.shimano_app.sap_orders_raw`
  UNION ALL
  SELECT 'sap_deliveries_raw',                MAX(_sync_timestamp) FROM `app-vendedores-shimano.shimano_app.sap_deliveries_raw`
  UNION ALL
  SELECT 'sap_returns_raw',                   MAX(_sync_timestamp) FROM `app-vendedores-shimano.shimano_app.sap_returns_raw`
  UNION ALL
  SELECT 'sap_items_raw',                     MAX(_sync_timestamp) FROM `app-vendedores-shimano.shimano_app.sap_items_raw`
  UNION ALL
  -- 2026-12-14: en sap_bp_raw esta columna es STRING; sin el cast la vista no compila.
  SELECT 'sap_bp_raw',                        MAX(SAFE_CAST(_sync_timestamp AS TIMESTAMP)) FROM `app-vendedores-shimano.shimano_app.sap_bp_raw`
),
-- 2026-12-14: frescura del snapshot semanal de costos (snapshot-avgprice-sl.yml).
-- Solo el job automatico: las cargas manuales o reconstruidas no cuentan.
costo_snapshot AS (
  SELECT MAX(snapshot_at) AS last_costo_snapshot_utc
  FROM `app-vendedores-shimano.shimano_app.costo_snapshot_semanal`
  WHERE STARTS_WITH(cost_source, 'oitm_avg_price_sl_')
),
agg AS (
  SELECT
    MAX(last_sync)                                             AS last_sync_utc,
    MIN(last_sync)                                             AS oldest_sync_utc,
    -- Cual tabla se sincronizo ultima (para diagnosticar cuando un endpoint SAP falla)
    ARRAY_AGG(table_name ORDER BY last_sync DESC LIMIT 1)[SAFE_OFFSET(0)] AS freshest_table,
    ARRAY_AGG(table_name ORDER BY last_sync ASC  LIMIT 1)[SAFE_OFFSET(0)] AS stalest_table
  FROM sync_ts_per_table
),
inv_stats AS (
  SELECT
    MAX(SAFE_CAST(doc_num AS INT64))     AS max_doc_num_invoice,
    MAX(doc_date)                        AS max_doc_date_invoice
  FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw`
)
SELECT
  agg.last_sync_utc,
  agg.oldest_sync_utc,
  DATETIME(agg.last_sync_utc, 'America/Argentina/Buenos_Aires')  AS last_sync_local,
  agg.freshest_table,
  agg.stalest_table,
  TIMESTAMP_DIFF(CURRENT_TIMESTAMP(), agg.last_sync_utc,   MINUTE) AS minutes_since_last_sync,
  TIMESTAMP_DIFF(CURRENT_TIMESTAMP(), agg.oldest_sync_utc, MINUTE) AS minutes_since_oldest_sync,
  -- Semaforo basado en minutes_since_last_sync (cuando corrio el sync ultima vez)
  -- NO en oldest (algunas tablas se refrescan menos frecuentemente por design)
  CASE
    WHEN TIMESTAMP_DIFF(CURRENT_TIMESTAMP(), agg.last_sync_utc, MINUTE) < 45  THEN 'OK'
    WHEN TIMESTAMP_DIFF(CURRENT_TIMESTAMP(), agg.last_sync_utc, MINUTE) < 120 THEN 'WARN'
    ELSE 'STALE'
  END                                                                AS status,
  inv_stats.max_doc_num_invoice,
  inv_stats.max_doc_date_invoice,
  -- Semaforo propio: NO modifica `status`, que mide el sync cada 30 minutos.
  -- STALE (rojo) = mas de 8 dias (192 horas) sin snapshot automatico, o ninguno.
  DATETIME(costo_snapshot.last_costo_snapshot_utc, 'America/Argentina/Buenos_Aires') AS last_costo_snapshot_local,
  ROUND(TIMESTAMP_DIFF(CURRENT_TIMESTAMP(), costo_snapshot.last_costo_snapshot_utc, MINUTE) / 1440, 2) AS days_since_costo_snapshot,
  IF(TIMESTAMP_DIFF(CURRENT_TIMESTAMP(), costo_snapshot.last_costo_snapshot_utc, MINUTE) <= 8 * 1440,
     'OK', 'STALE')                                                  AS costo_snapshot_status
FROM agg, inv_stats, costo_snapshot;

-- ============================================================
-- v_waitlist_disponible_ars — v997 (2026-09-18)
-- ============================================================
-- Alimenta card PowerBI "Total Espera $ARS = lo que va a entrar SAP HOY"
-- desde la Lista de Espera (coleccion Firestore `revision_waitlist`).
--
-- Regla de negocio v974: Lista de Espera NO compromete stock. Esta vista
-- estima cuanto de la lista se va a convertir en pedido efectivo CUANDO
-- el VDE confirme (usando stock actual + precio ARS de referencia).
--
-- Fuentes:
--   - waitlist_raw          - una row por (waitlist_doc, item), sync via
--                             sync_waitlist_from_firestore cada 30 min
--   - v_inventario          - stock_actual (Dep 11 pre-comprometidos) +
--                             price_pesca_ars (list 11 PESCA ARS)
--
-- Calculo por item:
--   qty_disponible_ahora = LEAST(item.qty, MAX(stock_actual, 0))
--   disponible_ars       = qty_disponible_ahora × price_pesca_ars
--
-- Vendor: preferimos owner_vendor (VDE que cargo el waitlist); fallback
-- vendor_assigned (default override si existe). Uppercase + trim para
-- matchear el slicer `assigned_vendor` del resto del tablero.
--
-- Uso en PBI:
--   Card "Total Espera $ARS"  = SUM(disponible_ars)                  filtro implicito por slicer vendor
--   Card "Items en espera"    = COUNT(*)
--   Card "Clientes en espera" = DISTINCTCOUNT(client_card_code)
--   Tabla detalle             = todos los campos, top 20 por disponible_ars DESC
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_waitlist_disponible_ars` AS
WITH waitlist AS (
  SELECT
    doc_id                                                           AS waitlist_id,
    item_index,
    client_name, client_province, client_locality, client_card_code,
    owner_uid, owner_email, owner_display_name,
    UPPER(TRIM(COALESCE(NULLIF(owner_vendor, ''), vendor_assigned)))  AS assigned_vendor,
    order_number,
    source,
    from_pedido_fs_id,
    from_pedido_month,
    delivery_method,
    item_code,
    item_desc,
    item_qty,
    first_disponible,
    first_stock_total,
    first_backorder,
    created_at,
    updated_at,
    _sync_timestamp
  FROM `app-vendedores-shimano.shimano_app.waitlist_raw`
  WHERE item_qty > 0
),
joined AS (
  SELECT
    w.*,
    inv.item_name                                                    AS inventario_item_name,
    inv.familia,
    inv.subfamilia,
    inv.stock_actual,
    inv.price_pesca_ars,
    -- disponible_ahora = min(qty pedida, stock actual clampeado a >=0).
    -- Nunca reservamos negativo: si el snapshot muestra stock=-5 por backorder
    -- viejo, tratamos como 0 (no hay stock real para servir).
    LEAST(w.item_qty, GREATEST(COALESCE(inv.stock_actual, 0), 0))    AS qty_disponible_ahora
  FROM waitlist w
  LEFT JOIN `app-vendedores-shimano.shimano_app.v_inventario` inv
    ON UPPER(TRIM(w.item_code)) = UPPER(TRIM(inv.item_code))
)
SELECT
  waitlist_id,
  item_index,
  assigned_vendor,
  client_card_code,
  client_name,
  client_province,
  client_locality,
  owner_uid,
  owner_email,
  owner_display_name,
  order_number,
  source,
  from_pedido_fs_id,
  from_pedido_month,
  delivery_method,
  item_code,
  item_desc,
  inventario_item_name,
  familia,
  subfamilia,
  item_qty                                                           AS qty_pedida,
  qty_disponible_ahora,
  item_qty - qty_disponible_ahora                                    AS qty_backorder_estimado,
  stock_actual                                                       AS stock_actual_dep11,
  price_pesca_ars,
  ROUND(qty_disponible_ahora * COALESCE(price_pesca_ars, 0), 2)      AS disponible_ars,
  ROUND(item_qty * COALESCE(price_pesca_ars, 0), 2)                  AS total_pedido_ars,
  ROUND((item_qty - qty_disponible_ahora) * COALESCE(price_pesca_ars, 0), 2) AS backorder_estimado_ars,
  first_disponible,
  first_stock_total,
  first_backorder,
  created_at,
  updated_at,
  _sync_timestamp
FROM joined;


-- ============================================================
-- v_ordenes_sap (2026-09-22): ORDENES DE VENTA SAP (ORDR + RDR1)
-- Grano: linea de orden. Fuente: sap_orders_raw.
--
-- Uso Power BI: cierra el embudo Oferta -> Orden -> Remito -> Factura,
-- todo SAP puro. Reemplaza v_pedidos_lines (que sale de la app y arrastra
-- backorder + facturado) como tabla de hecho de "Ordenes de Venta".
--
-- Estado de linea (RDR1.LineStatus): 'O' abierta / 'C' cerrada.
--   open_qty        = RemainingOpenQuantity (unidades pendientes)
--   open_amount_ars = OpenAmount * factor_descuento_cabecera
--                     (importe abierto NETO de descuento global)
--
-- Convenciones:
--   - Excluye cancelados: cancelled='tNO'.
--   - Prorrateo descuento cabecera igual que v_ofertas_lineas / v_remitos_lineas
--     (LineTotal * (1 - total_discount/suma_line_totals)).
--   - Vendedor: sales_person_code header + assigned_vendor via client_applications
--     (mismo pattern que ofertas/remitos).
--   - is_pesca: (items_group_code = 102).
--   - fecha = doc_date (ya es DATE nativo en el schema; NO se aplica TZ
--     porque no es TIMESTAMP). mes/anio/mes_idx derivados de doc_date.
--
-- IMPORTANTE Power BI: leer via Value.NativeQuery. El Storage Read API
-- del conector devuelve NULL en columnas calculadas de fecha en vistas
-- (fenomeno confirmado en v_backorder v1033).
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_ordenes_sap` AS
WITH
cliente_app AS (
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(
      JSON_VALUE(data, '$.assignedVendor')
      IGNORE NULLS
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS assigned_vendor_app
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
),
items AS (
  SELECT
    item_code,
    familia_norm                 AS familia,
    subfamilia_norm              AS subfamilia,
    (items_group_code = 102)     AS is_pesca
  FROM `app-vendedores-shimano.shimano_app.v_sap_items_enriched`
),
sum_lines_orders AS (
  SELECT
    doc_entry,
    SUM(SAFE_CAST(JSON_VALUE(ln, '$.LineTotal') AS FLOAT64)) AS suma_lineas
  FROM `app-vendedores-shimano.shimano_app.sap_orders_raw`,
       UNNEST(JSON_QUERY_ARRAY(lines_json)) AS ln
  WHERE COALESCE(cancelled, 'tNO') = 'tNO'
  GROUP BY doc_entry
)
SELECT
  -- Identificacion documento + linea
  o.doc_entry,
  o.doc_num,
  SAFE_CAST(JSON_VALUE(line, '$.LineNum') AS INT64)                     AS line_num,

  -- Fecha (doc_date ya es DATE nativo)
  o.doc_date,
  o.doc_date                                                            AS fecha,
  FORMAT_DATE('%Y-%m', o.doc_date)                                      AS mes,
  EXTRACT(YEAR FROM o.doc_date)                                         AS anio,
  EXTRACT(MONTH FROM o.doc_date)                                        AS mes_idx,

  -- Cliente
  o.card_code,
  o.card_name,

  -- Vendedor (mismo pattern que v_ofertas_lineas / v_remitos_lineas)
  o.sales_person_code                                                   AS slp_code,
  CASE
    WHEN o.sales_person_code BETWEEN 50 AND 55 THEN o.sales_person_code
    ELSE NULL
  END                                                                   AS `SlpCode Asignado`,
  ca.assigned_vendor_app                                                AS assigned_vendor,

  -- Producto
  JSON_VALUE(line, '$.ItemCode')                                        AS item_code,
  -- SO usa ItemDescription (no Dscription como quotations/deliveries)
  COALESCE(
    JSON_VALUE(line, '$.ItemDescription'),
    JSON_VALUE(line, '$.Dscription')
  )                                                                     AS descripcion,
  it.familia,
  it.subfamilia,
  it.is_pesca,

  -- Cantidades e importes
  SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64)                  AS cantidad,
  SAFE_CAST(JSON_VALUE(line, '$.Price') AS FLOAT64)                     AS precio_unitario,
  -- Importe linea NETO (post-descuento global cabecera, mismo criterio v388.1)
  SAFE_CAST(JSON_VALUE(line, '$.LineTotal') AS FLOAT64)
    * (1 - SAFE_DIVIDE(COALESCE(o.total_discount, 0), NULLIF(slo.suma_lineas, 0)))
                                                                        AS importe_linea_ars,

  -- Estado de linea + apertura pendiente
  -- SAP Service Layer devuelve 'bost_Open'/'bost_Close'; mapeo a 'O'/'C'
  -- para que Power BI/DAX escriba filtros mas cortos y coherentes con RDR1.
  CASE JSON_VALUE(line, '$.LineStatus')
    WHEN 'bost_Open'  THEN 'O'
    WHEN 'bost_Close' THEN 'C'
    ELSE NULL
  END                                                                   AS line_status,
  SAFE_CAST(JSON_VALUE(line, '$.RemainingOpenQuantity') AS FLOAT64)     AS open_qty,
  -- open_amount_ars: gate por LineStatus. SAP SL devuelve OpenAmount == LineTotal
  -- incluso en lineas cerradas (bug/design SAP: solo RemainingOpenQuantity se
  -- pone en 0 al cerrar). Sin este gate, SUM(open_amount) daria ~SUM(importe)
  -- confundiendo "orden neta" con "orden bruta". Se aplica el mismo prorrateo
  -- de descuento cabecera para coherencia con importe_linea_ars.
  CASE
    WHEN JSON_VALUE(line, '$.LineStatus') = 'bost_Open' THEN
      SAFE_CAST(JSON_VALUE(line, '$.OpenAmount') AS FLOAT64)
        * (1 - SAFE_DIVIDE(COALESCE(o.total_discount, 0), NULLIF(slo.suma_lineas, 0)))
    ELSE 0
  END                                                                   AS open_amount_ars,

  -- Metadata documento
  o.doc_currency,
  o.doc_rate,
  o.document_status,
  o._sync_timestamp
FROM `app-vendedores-shimano.shimano_app.sap_orders_raw` o,
     UNNEST(JSON_EXTRACT_ARRAY(o.lines_json)) AS line
LEFT JOIN sum_lines_orders slo ON slo.doc_entry = o.doc_entry
LEFT JOIN items             it  ON it.item_code = JSON_VALUE(line, '$.ItemCode')
LEFT JOIN cliente_app       ca  ON ca.card_code = o.card_code
WHERE COALESCE(o.cancelled, 'tNO') = 'tNO';


-- ============================================================
-- View: v_rentabilidad_bike  —  MOVED
-- ============================================================
-- La definicion canonica (y UNICA deployable) vive en
-- `bigquery/views/v_rentabilidad_bike.sql`. Se deploya con
-- `scripts/deploy_conciliacion_paiva.py --only=view`.
-- El bloque que estaba aqui (v4 2026-10-19) quedaba desactualizado tras
-- cada iteracion. Eliminado 2026-10-24 (cuarta ronda conciliacion Paiva).
--
-- scripts/apply_credit_notes_fix.py y scripts/apply_facturas_sap_slim.py
-- siguen leyendo este archivo pero NO tocan v_rentabilidad_bike (solo
-- v_facturas_sap y v_ventas_lineas).


-- ============================================================
-- View: dim_tipo_cambio
-- ============================================================
-- Dimension de tipos de cambio diarios desde ORTT (SAP B1).
-- Alimentada por sap_tipo_cambio_raw (sync via scripts/backfill_sap_ortt.py
-- + sync_sap_to_bigquery.py en el ciclo regular).
--
-- Grano: 1 fila por (fecha, moneda). Rango desde 2024-01-01.
-- Huecos (fines de semana, feriados): SIN FILA. El arrastre de la ultima
-- cotizacion conocida es decision DAX en Power BI (medida TC USD).
--
-- Spec: BIKE DASHBOARD/rentabilidad/CONTRATO_PBI.md + pedido Mariano
-- 2026-10-19 cierre Fase 2 Bike.
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.dim_tipo_cambio` AS
SELECT
  fecha,
  moneda,
  tasa,
  _sync_timestamp
FROM `app-vendedores-shimano.shimano_app.sap_tipo_cambio_raw`
WHERE fecha IS NOT NULL
  AND moneda IS NOT NULL
  AND tasa IS NOT NULL
  AND tasa > 0;


-- ============================================================
-- View: v_cartera_vendor (v1283, 2026-10-20 · fuente ampliada v1381, 2026-10-20)
-- ============================================================
-- Fuente del dashboard "Analisis de Cartera por Vendedor".
-- 1 fila por cliente de la cartera.
-- Enriquece con: ultima visita presencial, ultimo contacto, ultima compra
-- (SAP INVOICE neto de CREDIT_NOTE porque las NC vienen con importe negativo),
-- facturado 12M movil, deuda abierta, cliTipo, geo.
-- Consumida por CF syncCarteraVendorScheduled (04:00 ART).
--
-- v1381 (2026-10-20): FUENTE AMPLIADA client_applications + client_master.
-- Antes (v1283): solo client_master.vendor. Reporte Mariano 2026-10-20:
-- MAURICIO mostraba 16 clientes vs 58 reales. Causa: 425/577 docs (73%) de
-- client_master tienen vendor=null. La fuente REAL del vendor-cliente mapping
-- es `client_applications.assignedVendor` (mismo pattern que usa PBI via
-- `assigned_vendor_app`, documentado en linea 252-269 de este archivo).
--
-- Nuevo modelo:
--   1) Primaria: client_applications WHERE cardCodeSap+assignedVendor seteados
--      (fuente real del negocio, ya en uso por PBI).
--   2) Fallback: client_master WHERE sapCardCode+vendor seteados (legacy
--      clients sin alta en client_applications).
--   3) Dedupe por card_code con QUALIFY ROW_NUMBER, prioridad 1 > 2.
--
-- Field names reales confirmados 2026-10-20 (Task 1 pre-work, v1283):
--   client_master_raw_raw_latest.data: vendor (NO assignedVendor), sapCardCode
--     (NO cardCodeSap), provincia (NO province), localidad (NO locName),
--     clientName, cliTipo (sparse: solo ~7 docs lo tienen hoy).
--   client_applications_raw_raw_latest.data: assignedVendor, cardCodeSap,
--     provincia, localidad, clientName, cliTipo. Las keys para apps vs master
--     difieren historicamente (sapCardCode vs cardCodeSap).
--   v_visitas_full: NO existe client_id; match por card_code (SAP). Visitas
--     sin card_code (leads) NO entran -- consistente con spec linea 211.
--     Field de fecha es fecha_visita (NO fecha).
--   v_ventas_lineas: doc_kind IN ('INVOICE','CREDIT_NOTE'); los CN tienen
--     importe_linea_ars negativo, por eso SUM() ya da neto.
-- Caveat: conflicto de vendor entre fuentes (cardCode con vendorA en apps y
--   vendorB en master) gana apps. Esos casos son data sucia a conciliar manual.
-- ============================================================
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_cartera_vendor` AS

WITH cartera AS (
  SELECT
    * EXCEPT (source_priority)
  FROM (
    -- Fuente PRIMARIA: client_applications (fuente real del negocio, misma
    -- que usa PBI via assigned_vendor_app). Cubre clientes con alta app +
    -- cardCodeSap asignado + assignedVendor seteado.
    -- v1382 (2026-10-21): el nombre del cliente en client_applications vive en
    --   `comercio` (razon social) o `fantasia`, NO en clientName. v1381 uso
    --   clientName -> todos los nombres NULL. COALESCE para fallback.
    --   Tambien localidadFinal como fallback de localidad (varias altas antiguas
    --   solo tienen localidadFinal normalizada).
    SELECT
      CAST(NULL AS STRING)                                 AS client_id,
      JSON_VALUE(ca.data, '$.cardCodeSap')                 AS card_code,
      COALESCE(
        JSON_VALUE(ca.data, '$.comercio'),
        JSON_VALUE(ca.data, '$.fantasia')
      )                                                    AS client_name,
      JSON_VALUE(ca.data, '$.provincia')                   AS province,
      COALESCE(
        JSON_VALUE(ca.data, '$.localidad'),
        JSON_VALUE(ca.data, '$.localidadFinal')
      )                                                    AS loc_name,
      JSON_VALUE(ca.data, '$.cliTipo')                     AS cli_tipo,
      CASE
        WHEN UPPER(TRIM(JSON_VALUE(ca.data, '$.assignedVendor'))) = 'MARTIN BOIERO' THEN 'PACHI'
        ELSE UPPER(TRIM(JSON_VALUE(ca.data, '$.assignedVendor')))
      END                                                  AS vendor_key,
      1                                                    AS source_priority
    FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest` ca
    WHERE JSON_VALUE(ca.data, '$.cardCodeSap') IS NOT NULL
      AND TRIM(JSON_VALUE(ca.data, '$.cardCodeSap')) != ''
      AND JSON_VALUE(ca.data, '$.assignedVendor') IS NOT NULL
      AND TRIM(JSON_VALUE(ca.data, '$.assignedVendor')) != ''

    UNION ALL

    -- Fuente FALLBACK: client_master.vendor (legacy clients sin doc en
    -- client_applications). Mantiene compat con v1283 para los clientes que
    -- ya funcionaban + agrega los que SOLO existen en master.
    SELECT
      cm.document_id                                       AS client_id,
      JSON_VALUE(cm.data, '$.sapCardCode')                 AS card_code,
      JSON_VALUE(cm.data, '$.clientName')                  AS client_name,
      JSON_VALUE(cm.data, '$.provincia')                   AS province,
      JSON_VALUE(cm.data, '$.localidad')                   AS loc_name,
      JSON_VALUE(cm.data, '$.cliTipo')                     AS cli_tipo,
      CASE
        WHEN UPPER(TRIM(JSON_VALUE(cm.data, '$.vendor'))) = 'MARTIN BOIERO' THEN 'PACHI'
        ELSE UPPER(TRIM(JSON_VALUE(cm.data, '$.vendor')))
      END                                                  AS vendor_key,
      2                                                    AS source_priority
    FROM `app-vendedores-shimano.shimano_app.client_master_raw_raw_latest` cm
    WHERE JSON_VALUE(cm.data, '$.sapCardCode') IS NOT NULL
      AND TRIM(JSON_VALUE(cm.data, '$.sapCardCode')) != ''
      AND JSON_VALUE(cm.data, '$.vendor') IS NOT NULL
      AND TRIM(JSON_VALUE(cm.data, '$.vendor')) != ''
  )
  -- Dedupe por card_code: si aparece en ambas fuentes, se queda con la de
  -- client_applications (priority=1) por ser la fuente REAL del negocio.
  QUALIFY ROW_NUMBER() OVER (PARTITION BY card_code ORDER BY source_priority) = 1
),
visitas_agg AS (
  -- Match por card_code (SAP). Visitas sin card_code (leads sin alta SAP) se
  -- descartan por diseno (spec linea 211).
  SELECT
    card_code,
    MAX(IF(interaction_type = 'visita',   fecha_visita, NULL)) AS ultima_visita_presencial,
    MAX(IF(interaction_type = 'contacto', fecha_visita, NULL)) AS ultimo_contacto
  FROM `app-vendedores-shimano.shimano_app.v_visitas_full`
  WHERE card_code IS NOT NULL
    AND TRIM(card_code) != ''
  GROUP BY card_code
),
compras_agg AS (
  -- SUM(importe_linea_ars) ya da neto porque CREDIT_NOTE viene con signo negativo.
  -- ultima_compra se limita a INVOICE para no mostrar una NC como "ultima compra".
  SELECT
    card_code,
    MAX(IF(doc_kind = 'INVOICE', doc_date, NULL)) AS ultima_compra,
    SUM(IF(doc_date >= DATE_SUB(CURRENT_DATE('America/Argentina/Buenos_Aires'), INTERVAL 12 MONTH),
           importe_linea_ars, 0)) AS facturado_12m
  FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas`
  WHERE card_code IS NOT NULL
  GROUP BY card_code
),
deuda_agg AS (
  SELECT
    card_code,
    SUM(saldo_ars) AS deuda_abierta
  -- 2026-12-22: neto. Las notas de credito vienen con saldo negativo y restan
  -- (antes `WHERE saldo_ars > 0` las dejaba afuera). Puede dar negativo: saldo
  -- a favor del cliente.
  FROM `app-vendedores-shimano.shimano_app.v_deuda_facturas_detalle`
  GROUP BY card_code
)
SELECT
  c.vendor_key,
  c.client_id,
  c.card_code,
  c.client_name,
  c.province,
  c.loc_name,
  c.cli_tipo,
  v.ultima_visita_presencial,
  v.ultimo_contacto,
  co.ultima_compra,
  COALESCE(co.facturado_12m, 0) AS facturado_12m,
  COALESCE(d.deuda_abierta, 0)  AS deuda_abierta,
  DATE_DIFF(CURRENT_DATE('America/Argentina/Buenos_Aires'), v.ultima_visita_presencial, DAY) AS dias_sin_visita_presencial,
  DATE_DIFF(CURRENT_DATE('America/Argentina/Buenos_Aires'), v.ultimo_contacto,          DAY) AS dias_sin_contacto,
  DATE_DIFF(CURRENT_DATE('America/Argentina/Buenos_Aires'), co.ultima_compra,           DAY) AS dias_sin_compra
FROM cartera c
LEFT JOIN visitas_agg v  ON v.card_code  = c.card_code
LEFT JOIN compras_agg co ON co.card_code = c.card_code
LEFT JOIN deuda_agg   d  ON d.card_code  = c.card_code
;


-- ============================================================
-- View: v_backorder_dashboard  (Dashboard de Ventas, 2026-10-29)
-- ============================================================
-- Back order SAP vigente (v_backorder_lineas, ya deduplicado por v474)
-- reducido a pesca con vendedor asignado, listo para el Dashboard de Ventas
-- y para la foto diaria `backorder_daily_snapshot`.
-- Vendedor y provincia se resuelven con el MISMO join que v_ventas_lineas
-- (cliente_app.assignedVendor + prov_lookup canonizada); si cambia alla,
-- cambiar aca tambien.
-- Columnas: item_code, card_code, assigned_vendor, provincia_cliente,
--           familia, pendiente_uds, precio_unitario, pendiente_ars.
-- Etapa 0 (21/12/2026): definicion alineada con bigquery/etapa0/nueva/v_backorder_dashboard.sql.
-- Un test exige que sean iguales. Cambiar las dos juntas.
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_backorder_dashboard` AS
WITH prov_lookup AS (
  SELECT card_code, provincia AS provincia_raw
  FROM (
    SELECT card_code, provincia, priority,
           ROW_NUMBER() OVER (PARTITION BY card_code ORDER BY priority) AS rn
    FROM (
      SELECT
        JSON_VALUE(data, '$.cardCodeSap') AS card_code,
        UPPER(TRIM(JSON_VALUE(data, '$.provincia'))) AS provincia,
        1 AS priority
      FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
      WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') NOT IN ('(sin provincia)', '')
      UNION ALL
      SELECT
        JSON_VALUE(data, '$.sapCardCode') AS card_code,
        UPPER(TRIM(JSON_VALUE(data, '$.provincia'))) AS provincia,
        2 AS priority
      FROM `app-vendedores-shimano.shimano_app.client_master_raw_raw_latest`
      WHERE JSON_VALUE(data, '$.sapCardCode') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') NOT IN ('(sin provincia)', '')
    )
    WHERE card_code IS NOT NULL
  )
  WHERE rn = 1
),
cliente_app AS (
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(
      JSON_VALUE(data, '$.assignedVendor')
      IGNORE NULLS
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS assigned_vendor_app
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
)
SELECT
  b.sku                                                                 AS item_code,
  b.cliente_code                                                        AS card_code,
  ca.assigned_vendor_app                                                AS assigned_vendor,
  CASE
    WHEN prov.provincia_raw IN ('CIUDAD AUTÓNOMA DE BUENOS AIRES',
                                'CAPITAL FEDERAL',
                                'CIUDAD DE BUENOS AIRES') THEN 'CABA'
    WHEN prov.provincia_raw = 'CÓRDOBA'    THEN 'CORDOBA'
    WHEN prov.provincia_raw = 'ENTRE RÍOS' THEN 'ENTRE RIOS'
    WHEN prov.provincia_raw = 'TUCUMÁN'    THEN 'TUCUMAN'
    WHEN prov.provincia_raw = 'RÍO NEGRO'  THEN 'RIO NEGRO'
    WHEN prov.provincia_raw = 'NEUQUÉN'    THEN 'NEUQUEN'
    ELSE prov.provincia_raw
  END                                                                   AS provincia_cliente,
  b.familia                                                             AS familia,
  b.pendiente                                                           AS pendiente_uds,
  b.precio_unitario                                                     AS precio_unitario,
  b.pendiente * b.precio_unitario                                       AS pendiente_ars
FROM `app-vendedores-shimano.shimano_app.v_backorder_lineas` b
LEFT JOIN prov_lookup prov
  ON prov.card_code = b.cliente_code
LEFT JOIN cliente_app ca
  ON ca.card_code = b.cliente_code
WHERE b.is_pesca = TRUE
  AND ca.assigned_vendor_app IS NOT NULL;


-- ============================================================
-- Tabla: backorder_daily_snapshot  (Dashboard de Ventas, 2026-10-29)
-- ============================================================
-- La crea tambien sync_backorder_daily_snapshot (scripts/sync_sap_to_bigquery.py)
-- con el MISMO schema. Se repite aca, idempotente, para que la vista
-- v_backorder_reconstruido_mensual (que la lee) se pueda crear antes de la
-- primera foto diaria. Si cambia el schema alla, cambiarlo aca tambien.
CREATE TABLE IF NOT EXISTS `app-vendedores-shimano.shimano_app.backorder_daily_snapshot` (
  snapshot_date     DATE,
  item_code         STRING,
  card_code         STRING,
  assigned_vendor   STRING,
  provincia_cliente STRING,
  familia           STRING,
  pendiente_uds     FLOAT64,
  precio_unitario   FLOAT64,
  pendiente_ars     FLOAT64
)
PARTITION BY snapshot_date;


-- ============================================================
-- View: v_backorder_reconstruido_mensual  (Dashboard de Ventas, 2026-10-29)
-- ============================================================
-- Back order ESTIMADO a cada fin de mes, para los 12 meses previos a la
-- primera foto de backorder_daily_snapshot (si la tabla esta vacia: los 12
-- fines de mes previos al mes actual ART):
--
--   pendiente(M, linea SQ) = MAX(0, cantidad cotizada
--                                   - cantidad pasada a SO con SO.doc_date <= M)
--
-- considerando SOLO SQ con doc_date <= M y no canceladas, y SO no canceladas.
-- DEFINICION: se descuenta lo COPIADO A ORDEN DE VENTA, no lo facturado.
-- Se aparta del texto de la spec §3.2 (que habla de la cadena
-- Invoice -> SO -> SQ) por decision del controller (2026-10-29): la foto
-- diaria real sale de v_backorder_lineas, cuyo pendiente
-- (RemainingOpenQuantity de la SQ) baja cuando la cotizacion se copia a
-- una SO. Los meses estimados usan la misma definicion para que la serie
-- empalme sin salto con backorder_daily_snapshot.
-- La SO se vincula a la linea de SQ a nivel LINEA:
--   SO.line (BaseType 23, BaseEntry = SQ.doc_entry, BaseLine = SQ.LineNum)
-- Si la linea de SO no trae BaseLine, fallback: la linea de menor LineNum de
-- la SQ con el mismo ItemCode (asi una SO nunca se cuenta dos veces).
-- Valorizado con el Price de la linea de la SQ. Facturas y notas de credito
-- no intervienen.
--
-- Vendedor/provincia/pesca: MISMA resolucion que v_backorder_dashboard
-- (cliente_app.assignedVendor + prov_lookup canonizada; pesca = item en
-- v_sap_items_enriched, familia = familia_norm). Vendedor/provincia son los
-- de HOY, no los de M. Si cambia alla, cambiar aca tambien.
--
-- Limitaciones conocidas (por eso es "estimado"):
--   * SQ canceladas/modificadas despues de M no se ven como eran en M.
--   * Lineas de SQ cerradas a mano en SAP sin pasar a SO cuentan como
--     pendientes en todos los meses posteriores a la SQ.
--   * SO sin cadena a SQ (venta directa) no descuentan de nada.
--   * Las tablas raw traen 24 meses: SQ anteriores a eso no aparecen, los
--     meses mas viejos pueden quedar cortos.
--   * No aplica la deduplicacion v474 (sqs_a_excluir) de v_backorder_lineas.
--
-- Columnas: mes_fin, item_code, card_code, assigned_vendor,
--           provincia_cliente, familia, pendiente_uds, pendiente_ars.
-- Grano: 1 fila por (mes_fin, item_code, card_code, assigned_vendor,
--        provincia_cliente, familia). Pensada para UNION con
--        backorder_daily_snapshot (mes_fin <-> snapshot_date).
-- Etapa 0 (21/12/2026): definicion alineada con bigquery/etapa0/nueva/v_backorder_reconstruido_mensual.sql.
-- Un test exige que sean iguales. Cambiar las dos juntas.
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_backorder_reconstruido_mensual` AS
WITH meses AS (
  -- 12 fines de mes estrictamente anteriores al mes de la primera foto.
  SELECT LAST_DAY(DATE_SUB(base.mes_ini, INTERVAL n MONTH)) AS mes_fin
  FROM (
    SELECT DATE_TRUNC(
             COALESCE(
               (SELECT MIN(snapshot_date)
                FROM `app-vendedores-shimano.shimano_app.backorder_daily_snapshot`),
               CURRENT_DATE('America/Argentina/Buenos_Aires')),
             MONTH) AS mes_ini
  ) base,
  UNNEST(GENERATE_ARRAY(1, 12)) AS n
),
-- Lineas de SQ no canceladas (1 fila por doc_entry + LineNum).
sq_lineas AS (
  SELECT
    q.doc_entry                                                        AS sq_doc_entry,
    q.doc_date                                                         AS sq_doc_date,
    q.card_code,
    COALESCE(SAFE_CAST(JSON_VALUE(line, '$.LineNum') AS INT64), off)   AS sq_line_num,
    JSON_VALUE(line, '$.ItemCode')                                     AS item_code,
    SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64)               AS qty,
    -- Etapa 0, error 7 (fecha_cierre): oferta o linea cerrada = ultima modificacion;
    -- SAP no guarda la fecha de cierre. Antes quedaba pendiente para siempre (fecha_cierre).
    IF(q.document_status = 'bost_Close' OR JSON_VALUE(line, '$.LineStatus') = 'bost_Close', q.update_date, NULL) AS fecha_cierre,
    SAFE_CAST(JSON_VALUE(line, '$.Price') AS FLOAT64)                  AS precio_unitario
  FROM `app-vendedores-shimano.shimano_app.sap_quotations_raw` q,
  UNNEST(JSON_EXTRACT_ARRAY(q.lines_json)) AS line WITH OFFSET off
  WHERE COALESCE(q.cancelled, 'tNO') = 'tNO'
    AND q.doc_date IS NOT NULL
    AND JSON_VALUE(line, '$.ItemCode') IS NOT NULL
    AND SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64) > 0
  -- Defensa contra filas raw repetidas (hoy WRITE_TRUNCATE, no deberia haber).
  QUALIFY ROW_NUMBER() OVER (
    PARTITION BY q.doc_entry,
                 COALESCE(SAFE_CAST(JSON_VALUE(line, '$.LineNum') AS INT64), off)) = 1
),
-- Fallback sin BaseLine: menor LineNum de la SQ con ese ItemCode.
sq_min_linea AS (
  SELECT sq_doc_entry, item_code, MIN(sq_line_num) AS sq_line_num
  FROM sq_lineas
  GROUP BY sq_doc_entry, item_code
),
-- Lineas de SO no canceladas que vienen de una SQ (BaseType 23).
so_lineas AS (
  SELECT
    o.doc_entry                                                        AS so_doc_entry,
    o.doc_date                                                         AS so_doc_date,
    COALESCE(SAFE_CAST(JSON_VALUE(line, '$.LineNum') AS INT64), off)   AS so_line_num,
    JSON_VALUE(line, '$.ItemCode')                                     AS item_code,
    SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64)               AS qty,
    SAFE_CAST(JSON_VALUE(line, '$.BaseEntry') AS INT64)                AS sq_doc_entry,
    SAFE_CAST(JSON_VALUE(line, '$.BaseLine') AS INT64)                 AS sq_base_line
  FROM `app-vendedores-shimano.shimano_app.sap_orders_raw` o,
  UNNEST(JSON_EXTRACT_ARRAY(o.lines_json)) AS line WITH OFFSET off
  WHERE COALESCE(o.cancelled, 'tNO') = 'tNO'
    AND o.doc_date IS NOT NULL
    AND SAFE_CAST(JSON_VALUE(line, '$.BaseType') AS INT64) = 23
    AND JSON_VALUE(line, '$.BaseEntry') IS NOT NULL
    AND SAFE_CAST(JSON_VALUE(line, '$.Quantity') AS FLOAT64) > 0
  QUALIFY ROW_NUMBER() OVER (
    PARTITION BY o.doc_entry,
                 COALESCE(SAFE_CAST(JSON_VALUE(line, '$.LineNum') AS INT64), off)) = 1
),
-- Cantidad pasada a SO por linea de SQ y fecha de SO. Cada linea de SO
-- (doc_entry + LineNum unicos) apunta a UNA sola linea de SQ: no hay
-- duplicacion.
pasado_a_so AS (
  SELECT
    so.sq_doc_entry,
    COALESCE(so.sq_base_line, fb.sq_line_num) AS sq_line_num,
    so.so_doc_date,
    SUM(so.qty)                               AS qty_pasada
  FROM so_lineas so
  LEFT JOIN sq_min_linea fb
    ON fb.sq_doc_entry = so.sq_doc_entry
    AND fb.item_code = so.item_code
  WHERE COALESCE(so.sq_base_line, fb.sq_line_num) IS NOT NULL
  GROUP BY 1, 2, 3
),
-- Pendiente por linea de SQ y fin de mes, clamp a 0 por linea.
pendiente_linea AS (
  SELECT
    m.mes_fin,
    s.sq_doc_entry,
    s.sq_line_num,
    s.card_code,
    s.item_code,
    s.precio_unitario,
    GREATEST(s.qty - COALESCE(SUM(ps.qty_pasada), 0), 0) AS pendiente_uds
  FROM sq_lineas s
  JOIN meses m
    ON s.sq_doc_date <= m.mes_fin
   AND (s.fecha_cierre IS NULL OR s.fecha_cierre > m.mes_fin)  -- error 7: fecha_cierre
  LEFT JOIN pasado_a_so ps
    ON ps.sq_doc_entry = s.sq_doc_entry
    AND ps.sq_line_num = s.sq_line_num
    AND ps.so_doc_date <= m.mes_fin
  GROUP BY m.mes_fin, s.sq_doc_entry, s.sq_line_num, s.card_code,
           s.item_code, s.precio_unitario, s.qty
),
prov_lookup AS (
  SELECT card_code, provincia AS provincia_raw
  FROM (
    SELECT card_code, provincia, priority,
           ROW_NUMBER() OVER (PARTITION BY card_code ORDER BY priority) AS rn
    FROM (
      SELECT
        JSON_VALUE(data, '$.cardCodeSap') AS card_code,
        UPPER(TRIM(JSON_VALUE(data, '$.provincia'))) AS provincia,
        1 AS priority
      FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
      WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') NOT IN ('(sin provincia)', '')
      UNION ALL
      SELECT
        JSON_VALUE(data, '$.sapCardCode') AS card_code,
        UPPER(TRIM(JSON_VALUE(data, '$.provincia'))) AS provincia,
        2 AS priority
      FROM `app-vendedores-shimano.shimano_app.client_master_raw_raw_latest`
      WHERE JSON_VALUE(data, '$.sapCardCode') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') IS NOT NULL
        AND JSON_VALUE(data, '$.provincia') NOT IN ('(sin provincia)', '')
    )
    WHERE card_code IS NOT NULL
  )
  WHERE rn = 1
),
cliente_app AS (
  SELECT
    JSON_VALUE(data, '$.cardCodeSap') AS card_code,
    ARRAY_AGG(
      JSON_VALUE(data, '$.assignedVendor')
      IGNORE NULLS
      ORDER BY document_id
      LIMIT 1
    )[SAFE_OFFSET(0)] AS assigned_vendor_app
  FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
  WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
    AND JSON_VALUE(data, '$.cardCodeSap') != ''
  GROUP BY card_code
)
SELECT
  p.mes_fin,
  p.item_code,
  p.card_code,
  ca.assigned_vendor_app                                                AS assigned_vendor,
  CASE
    WHEN prov.provincia_raw IN ('CIUDAD AUTÓNOMA DE BUENOS AIRES',
                                'CAPITAL FEDERAL',
                                'CIUDAD DE BUENOS AIRES') THEN 'CABA'
    WHEN prov.provincia_raw = 'CÓRDOBA'    THEN 'CORDOBA'
    WHEN prov.provincia_raw = 'ENTRE RÍOS' THEN 'ENTRE RIOS'
    WHEN prov.provincia_raw = 'TUCUMÁN'    THEN 'TUCUMAN'
    WHEN prov.provincia_raw = 'RÍO NEGRO'  THEN 'RIO NEGRO'
    WHEN prov.provincia_raw = 'NEUQUÉN'    THEN 'NEUQUEN'
    ELSE prov.provincia_raw
  END                                                                   AS provincia_cliente,
  it.familia_norm                                                       AS familia,
  SUM(p.pendiente_uds)                                                  AS pendiente_uds,
  SUM(p.pendiente_uds * COALESCE(p.precio_unitario, 0))                 AS pendiente_ars
FROM pendiente_linea p
-- INNER JOIN = solo pesca (mismo criterio que is_pesca en v_backorder_lineas).
JOIN `app-vendedores-shimano.shimano_app.v_sap_items_enriched` it
  ON it.item_code = p.item_code
LEFT JOIN prov_lookup prov
  ON prov.card_code = p.card_code
LEFT JOIN cliente_app ca
  ON ca.card_code = p.card_code
WHERE p.pendiente_uds > 0
  AND ca.assigned_vendor_app IS NOT NULL
-- Ordinales: evita ambiguedad entre alias y columnas homonimas de los joins.
GROUP BY 1, 2, 3, 4, 5, 6;

-- ============================================================
-- v_cobros_factura — v1553 (2026-11-05)
-- ============================================================
-- Fecha de cobro LITERAL por factura (OINV) para habilitar DSO literal en PBI.
-- DSO = AVERAGEX(facturas cobradas, dias_cobro).
--
-- Fuente:
--   sap_incoming_payment_invoices_raw (RCT2) — cada linea aplica un pago ORCT a una
--   factura OINV especifica con monto aplicado. Sincronizada por sync_sap_to_bigquery.py
--   via /IncomingPayments({doc_entry})/PaymentInvoices (fetch per-doc, $expand rechazado
--   por Shimano SL — mismo bug que PaymentChecks).
--
-- Regla de fecha_cobro (Opcion A, confirmada por Mariano 2026-11-05):
--   fecha_cobro = fecha del pago (ORCT.DocDate) cuyo acumulado FIFO (ordenado por
--   payment_doc_date ASC, payment_doc_entry ASC) llega a cubrir >= doc_total * 0.9999.
--   Es decir: el pago que CIERRA la factura.
--   Facturas con saldo > 0 al corte (no cobradas 100%) -> fecha_cobro = NULL.
--   NCs aplicadas a una factura (invoice_type='it_CreditNote') se cuentan como pagos
--   negativos — pueden adelantar o retroceder la fecha_cobro final (edge case raro).
--
-- Grano: 1 row por factura (doc_kind='INVOICE'). Credit notes y cancelled excluidas.
--
-- Shape expuesto a PBI (columnas):
--   doc_entry, doc_num, doc_date, card_code, card_name, vendor, es_bike, is_pesca,
--   doc_total_ars, monto_cobrado_ars, saldo_ars, fecha_cobro, dias_cobro,
--   document_status, created_date.
CREATE OR REPLACE VIEW `app-vendedores-shimano.shimano_app.v_cobros_factura` AS
WITH
-- Aplicaciones de pago vigentes (sin header cancelado, solo tipo Invoice o CreditNote).
-- Nota: las NCs vienen como invoice_type='it_CreditNote' + sum_applied > 0; en RCT2 SAP
-- no distingue signo — es simplemente "monto aplicado a este documento". Para el calculo
-- FIFO contra una factura puntual solo contamos lineas con invoice_type='it_Invoice'
-- y invoice_doc_entry = <la factura que me interesa>.
aplicaciones AS (
  SELECT
    pi.invoice_doc_entry,
    pi.payment_doc_entry,
    pi.payment_doc_date,
    pi.sum_applied
  FROM `app-vendedores-shimano.shimano_app.sap_incoming_payment_invoices_raw` pi
  WHERE pi.invoice_type = 'it_Invoice'
    AND (pi.payment_cancelled IS NULL OR pi.payment_cancelled != 'tYES')
    AND pi.sum_applied > 0
    AND pi.payment_doc_date IS NOT NULL
),
-- Acumulado FIFO por factura.
aplicaciones_cum AS (
  SELECT
    invoice_doc_entry,
    payment_doc_entry,
    payment_doc_date,
    sum_applied,
    SUM(sum_applied) OVER (
      PARTITION BY invoice_doc_entry
      ORDER BY payment_doc_date ASC, payment_doc_entry ASC
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS cumulative_pagado
  FROM aplicaciones
),
-- Fecha de cobro = MIN(payment_doc_date WHERE cumulative_pagado >= doc_total * 0.9999).
fechas_cobro AS (
  SELECT
    ac.invoice_doc_entry                                 AS doc_entry,
    MIN(ac.payment_doc_date)                             AS fecha_cobro,
    MIN(ac.payment_doc_entry)                            AS payment_doc_entry_cierre
  FROM aplicaciones_cum ac
  JOIN `app-vendedores-shimano.shimano_app.v_facturas_sap` f
    ON f.doc_entry = ac.invoice_doc_entry
   AND f.doc_kind = 'INVOICE'
  WHERE ac.cumulative_pagado >= f.doc_total * 0.9999
  GROUP BY ac.invoice_doc_entry
)
SELECT
  f.doc_entry,
  f.doc_num,
  f.doc_date,
  f.card_code,
  f.card_name_bp                                         AS card_name,
  -- Vendedor desde la app (mismo criterio que v_facturado_cobrado_deuda_por_vendedor
  -- y v_deuda_facturas_detalle — alinea los reportes).
  f.assigned_vendor                                      AS vendor,
  f.es_bike,
  -- is_pesca = NOT es_bike. es_bike se marca a nivel CLIENTE (v_facturas_sap v4,
  -- 2026-09-09). Un cliente que NUNCA tuvo facturas con items bike queda es_bike=FALSE
  -- y por lo tanto is_pesca=TRUE. Util para filtrar DSO Pesca SAR en el tablero SAR.
  (NOT f.es_bike)                                        AS is_pesca,
  f.doc_total                                            AS doc_total_ars,
  f.paid_to_date                                         AS monto_cobrado_ars,
  f.saldo_ars,
  f.document_status,
  f.dias_vencido,
  fc.fecha_cobro,
  SAFE_CAST(DATE_DIFF(fc.fecha_cobro, f.doc_date, DAY) AS INT64) AS dias_cobro,
  fc.payment_doc_entry_cierre                            AS pago_cierre_doc_entry,
  f.create_date                                          AS created_date,
  f._sync_timestamp                                      AS factura_sync_ts
FROM `app-vendedores-shimano.shimano_app.v_facturas_sap` f
LEFT JOIN fechas_cobro fc
  ON fc.doc_entry = f.doc_entry
WHERE f.doc_kind = 'INVOICE'
  AND f.cancelled != 'tYES'
  AND f.doc_total > 0;
