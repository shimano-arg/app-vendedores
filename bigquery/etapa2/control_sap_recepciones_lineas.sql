-- Control de shimano_stg.sap_recepciones_lineas contra sap_purchase_delivery_notes_raw y v_entradas_stock. Todo tiene que dar 0, menos lineas_comparadas.
-- Si SAP mandó un documento entre la carga y el control puede no dar 0: repetir a los 5 minutos.
-- La vista (tipo PDN) solo muestra las líneas con artículo y cantidad mayor a cero.
WITH stg AS (SELECT * FROM `app-vendedores-shimano.shimano_stg.sap_recepciones_lineas`),
-- Todos los documentos, también los anulados, contra el JSON original.
documentos AS (
  SELECT doc_entry, COUNT(*) AS lineas, ROUND(SUM(quantity), 4) AS cantidad, ROUND(SUM(line_total), 2) AS importe
  FROM stg GROUP BY doc_entry
),
documentos_crudos AS (
  SELECT doc_entry, COUNT(*) AS lineas,
    ROUND(SUM(CAST(JSON_VALUE(l, '$.Quantity') AS FLOAT64)), 4) AS cantidad,
    ROUND(SUM(CAST(JSON_VALUE(l, '$.LineTotal') AS FLOAT64)), 2) AS importe
  FROM `app-vendedores-shimano.shimano_app.sap_purchase_delivery_notes_raw`, UNNEST(JSON_QUERY_ARRAY(lines_json)) AS l
  GROUP BY doc_entry
),
lineas_stg AS (
  SELECT doc_entry, item_code, quantity AS cantidad, warehouse_code AS deposito,
    CAST(NULL AS STRING) AS deposito_origen, line_total AS importe
  FROM stg
  WHERE COALESCE(cancelled, 'tNO') = 'tNO' AND item_code IS NOT NULL AND quantity > 0
),
lineas_vista AS (
  SELECT doc_entry, sku, cantidad_recibida, warehouse_destino, warehouse_origen, importe_linea
  FROM `app-vendedores-shimano.shimano_app.v_entradas_stock` WHERE tipo_doc = 'PDN'
),
-- Se arma par por par: así también saltan las repetidas. El importe se compara sin redondear, porque
-- la vista suma las líneas en otro orden y un medio centavo justo puede redondear para otro lado.
en_stg AS (
  SELECT clave, importe, ROW_NUMBER() OVER (PARTITION BY clave ORDER BY importe) AS n
  FROM (SELECT TO_JSON_STRING((SELECT AS STRUCT x.* EXCEPT (importe))) AS clave, importe FROM lineas_stg x)
),
en_vista AS (
  SELECT clave, importe, ROW_NUMBER() OVER (PARTITION BY clave ORDER BY importe) AS n
  FROM (SELECT TO_JSON_STRING((SELECT AS STRUCT x.* EXCEPT (importe))) AS clave, importe FROM (SELECT * FROM lineas_stg WHERE FALSE UNION ALL SELECT * FROM lineas_vista) x)
),
pares AS (
  SELECT s.clave AS clave_stg, v.clave AS clave_vista, s.importe AS importe_stg, v.importe AS importe_vista
  FROM en_stg s FULL OUTER JOIN en_vista v ON s.clave = v.clave AND s.n = v.n
)
SELECT
  (SELECT COUNT(*) - COUNT(DISTINCT CONCAT(doc_entry, '-', line_num)) FROM stg) AS repetidos,
  (SELECT COUNT(*) FROM documentos d FULL OUTER JOIN documentos_crudos c USING (doc_entry)
    WHERE d.lineas IS DISTINCT FROM c.lineas
      OR ABS(IFNULL(d.cantidad, 0) - IFNULL(c.cantidad, 0)) > 0.001
      OR ABS(IFNULL(d.importe, 0) - IFNULL(c.importe, 0)) > 0.01) AS documentos_con_diferencia,
  (SELECT COUNTIF(clave_vista IS NULL) FROM pares) AS solo_en_staging,
  (SELECT COUNTIF(clave_stg IS NULL) FROM pares) AS solo_en_vista,
  (SELECT COUNTIF(clave_stg IS NOT NULL AND clave_vista IS NOT NULL AND (
      (importe_stg IS NULL) != (importe_vista IS NULL) OR ABS(importe_stg - importe_vista) > 0.001))
    FROM pares) AS importes_distintos,
  (SELECT COUNT(*) FROM pares) AS lineas_comparadas -- informativo: no tiene que ser 0
