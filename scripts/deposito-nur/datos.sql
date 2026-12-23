-- Solo lectura. Reemplazar PROYECTO. Guardar cada resultado como JSON, fuera del repo.

-- 1) pedidos.json
SELECT document_id AS id, data
FROM `PROYECTO.shimano_app.pedidos_raw_raw_latest`
WHERE operation != 'DELETE'
  AND SUBSTR(COALESCE(JSON_VALUE(data, '$.firstInvoicedAt'), JSON_VALUE(data, '$.createdAt')), 1, 10) >= '2026-09-24';

-- 2) remitos.json
SELECT DISTINCT CAST(d.fol_num_from AS STRING) AS remito,
  COALESCE(JSON_VALUE(l, '$.BaseEntry'), JSON_VALUE(l, '$.base_entry')) AS factura
FROM `PROYECTO.shimano_app.sap_deliveries_raw` d, UNNEST(JSON_QUERY_ARRAY(d.lines_json)) l
WHERE d.doc_date >= '2026-09-24' AND d.cancelled = 'tNO' AND d.fol_num_from IS NOT NULL
  AND COALESCE(JSON_VALUE(l, '$.BaseType'), JSON_VALUE(l, '$.base_type')) = '13';
