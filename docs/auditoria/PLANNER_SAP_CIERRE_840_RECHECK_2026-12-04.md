# Revisión del cierre SAP del Planner — #840

## Alcance y evidencia

La evidencia de producción no se da por comprobada en esta rama. No se tuvo
acceso a Cloud Logging, al documento real de Firestore ni al Service Layer SAP
con credenciales de solo lectura. Por eso `840-fixture` y los DocEntry del caso
son únicamente un fixture reproducible; no se usaron para autorizar una baja o
un cambio en producción.

Falta obtener, después del deploy de #1671:

- el ID real del documento Firestore del pedido #840 y su `transferidoSAP.docEntry`;
- las entradas de Cloud Logging de `syncSapQuotationClosuresToApp`,
  `syncSapInvoicesToApp` y `triggerPlannerSync`, buscando `evidence incomplete;
  retry` y `linked order verified`;
- `app_config/sap_sync_state.lastInvoiceDocEntry` y `mode`, sin modificarlos;
- las respuestas SAP de solo lectura con `DocEntry`, `DocNum`, `Cancelled` y
  líneas de la oferta, orden e invoice. El número fiscal
  `00003-00043908` no se trata como `DocEntry`.

## Causa reproducida en código

1. `listCandidatePedidos` obtenía todas las candidatas, las ordenaba por
   `transferidoSAP.docEntry` ascendente y recortaba a 100 antes de cruzarlas
   con el lote de SQ cerradas. Cien candidatas abiertas podían ocultar la
   siguiente SQ cerrada histórica. El lote de SAP además tiene un límite de
   2.000; si la paginación devolvía la misma página, el código anterior podía
   consumir el límite sin avanzar.
2. `classifyClosedQuotation` devolvía `retry` en cuanto faltaba `TargetType` en
   una línea de la oferta. Esa ausencia correctamente impedía declarar un cierre
   manual, pero también impedía buscar una orden por la evidencia real de sus
   líneas.

El parche cruza primero el pool completo de candidatas con el lote cerrado y
prioriza coincidencias; cuando el lote descendente llega a 2.000, consulta de
forma dirigida los `DocEntry` de candidatas más antiguas. Detecta páginas
repetidas y deja la corrida en retry. La clasificación permite `TargetType`
ausente solo para continuar buscando órdenes; la relación válida sigue
requiriendo `BaseType=23`, `BaseEntry` y `BaseLine`. Sin vínculo completo queda
pendiente y nunca crea `sap_manual_close`.

## Conciliación dirigida, dry-run

La herramienta no inicializa Firebase, no inicia sesión en SAP y no escribe.
Recibe un export/fixture explícito:

```text
node scripts/preview-sap-quotation-reconciliation.mjs \
  --fixture tests/fixtures/sap-quotation-840.json
```

Verifica Oferta → Orden → Factura por `DocEntry` y por líneas
`BaseType/BaseEntry/BaseLine`, excluye facturas anuladas, deduplica el mismo
`invoice.DocEntry`, muestra antes/después por línea y conserva el historial del
cierre automático. Si la factura es parcial, el resultado permanece pendiente
de facturar; no fuerza `Facturado`. `--apply` está bloqueado por diseño.

Para staging, exportar primero los tres documentos y el pedido por sus IDs
reales, ejecutar la vista previa, entrar al Planner, refrescar y comprobar la
tarjeta. No reiniciar `lastInvoiceDocEntry`, no ejecutar barridos masivos y no
aplicar la vista previa sin una autorización separada.

## Checks ejecutados

- Regresiones de cierres, selección por lote, paginación repetida, lookahead y
  `TargetType` ausente: **43/43**.
- Biome sobre los archivos cambiados: **sin errores**.
- Vista previa sintética de #840: cadena `2000690 → 21296 → 20430`, 16 unidades,
  resultado `Facturado` solo en el dry-run.

La tarjeta real de #840 y las corridas posteriores al deploy quedan **no
verificadas** hasta disponer de los exports/logs indicados arriba.
