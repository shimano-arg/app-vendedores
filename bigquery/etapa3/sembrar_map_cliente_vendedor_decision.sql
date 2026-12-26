-- Siembra de map_cliente_vendedor_decision. NO correr sin el OK. Se corre UNA sola vez: después se edita a mano en BigQuery.
-- Con IF NOT EXISTS, volver a correrla no pisa los cambios hechos a mano.
-- Es para los clientes que ninguna regla resuelve. Una fila por división ('PESCA' o 'BIKE').
-- Arranca con una decisión del 25/12/2026: la cuenta de división 3 que en la app figura como EMPLEADO
-- y en SAP tiene el código genérico queda sin asignar. Se busca por esas condiciones porque el repo
-- es público y no puede llevar su código.
CREATE TABLE IF NOT EXISTS `app-vendedores-shimano.shimano_model.map_cliente_vendedor_decision` (
  card_code STRING NOT NULL, division STRING NOT NULL, vendedor_key STRING NOT NULL, motivo STRING, fecha DATE
) OPTIONS (description = 'Asignación manual: vendedor decidido a mano para un cliente que las reglas no resuelven. Gana sobre map_cliente_vendedor. Clave: card_code y division (PESCA o BIKE).')
AS
SELECT UPPER(TRIM(b.card_code)) AS card_code, division, 'SIN_ASIGNAR' AS vendedor_key,
  'Sin vendedor en la app ni en SAP' AS motivo, DATE '2026-12-25' AS fecha
FROM `app-vendedores-shimano.shimano_app.sap_bp_raw` b
CROSS JOIN UNNEST(['PESCA', 'BIKE']) AS division
WHERE b.u_division = '3' AND b.sales_person_code = 19 AND NOT STARTS_WITH(UPPER(TRIM(b.card_code)), 'EMPL')
  AND EXISTS (
    SELECT 1 FROM `app-vendedores-shimano.shimano_stg.app_altas` a
    WHERE UPPER(TRIM(JSON_VALUE(a.data, '$.cardCodeSap'))) = UPPER(TRIM(b.card_code))
      AND UPPER(TRIM(JSON_VALUE(a.data, '$.assignedVendor'))) = 'EMPLEADO'
  );
