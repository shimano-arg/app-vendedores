-- Cartera neta: v_cartera_vendor contra el saldo abierto de SAP calculado aparte
-- (facturas menos notas de crédito, desde las tablas de SAP, sin pasar por
-- v_deuda_facturas_detalle). Se corre antes y después de aplicar la vista.
-- Después: clientes_con_diferencia = 0 y clientes = clientes_distintos.
WITH sap AS (
  SELECT card_code, SUM(saldo) AS saldo, SUM(IF(saldo < 0, saldo, 0)) AS notas FROM (
    SELECT card_code, doc_total - IFNULL(paid_to_date, 0) AS saldo
    FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw`
    WHERE document_status = 'bost_Open' AND cancelled = 'tNO' AND doc_total - IFNULL(paid_to_date, 0) > 0.01
    UNION ALL
    SELECT card_code, -(doc_total - IFNULL(paid_to_date, 0))
    FROM `app-vendedores-shimano.shimano_app.sap_credit_notes_raw`
    WHERE document_status = 'bost_Open' AND cancelled = 'tNO' AND doc_total - IFNULL(paid_to_date, 0) > 0.01)
  WHERE card_code NOT IN (SELECT card_code FROM `app-vendedores-shimano.shimano_app.dim_intercompany` WHERE card_code IS NOT NULL)
  GROUP BY card_code)
SELECT COUNT(*) AS clientes, COUNT(DISTINCT c.card_code) AS clientes_distintos,
  ROUND(SUM(c.deuda_abierta)) AS deuda_vista, ROUND(SUM(s.saldo)) AS deuda_sap_neta,
  COUNTIF(ABS(c.deuda_abierta - IFNULL(s.saldo, 0)) > 1) AS clientes_con_diferencia,
  COUNTIF(c.deuda_abierta < 0) AS clientes_con_saldo_a_favor
FROM `app-vendedores-shimano.shimano_app.v_cartera_vendor` c
LEFT JOIN sap s USING (card_code)
