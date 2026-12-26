-- Control de shimano_stg.sap_devoluciones_lineas contra sap_returns_raw y v_remitos_lineas. Todo tiene que dar 0, menos lineas_comparadas.
-- Si SAP mandó un documento entre la carga y el control puede no dar 0: repetir a los 5 minutos.
-- La vista solo muestra las no anuladas, con signo negativo; el staging no cambia el signo.
WITH stg AS (SELECT * FROM `app-vendedores-shimano.shimano_stg.sap_devoluciones_lineas`),
-- Todos los documentos, también los anulados, contra el JSON original.
documentos AS (
  SELECT doc_entry, COUNT(*) AS lineas, ROUND(SUM(quantity), 4) AS cantidad, ROUND(SUM(line_total), 2) AS importe
  FROM stg GROUP BY doc_entry
),
documentos_crudos AS (
  SELECT doc_entry, COUNT(*) AS lineas,
    ROUND(SUM(CAST(JSON_VALUE(l, '$.Quantity') AS FLOAT64)), 4) AS cantidad,
    ROUND(SUM(CAST(JSON_VALUE(l, '$.LineTotal') AS FLOAT64)), 2) AS importe
  FROM `app-vendedores-shimano.shimano_app.sap_returns_raw`, UNNEST(JSON_QUERY_ARRAY(lines_json)) AS l
  GROUP BY doc_entry
),
lineas_stg AS (
  SELECT doc_entry, item_code, -quantity AS cantidad, base_type, base_entry, base_line,
    -line_total
      * (1 - SAFE_DIVIDE(COALESCE(total_discount, 0), NULLIF(SUM(line_total) OVER (PARTITION BY doc_entry), 0))) AS importe
  FROM stg WHERE cancelled = 'tNO'
),
lineas_vista AS (
  SELECT remito_doc_entry, item_code, cantidad, base_type, base_entry, base_line, importe_linea_ars
  FROM `app-vendedores-shimano.shimano_app.v_remitos_lineas` WHERE source = 'RETURN'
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
