# Vista previa read-only — Planner / pedido #840

Fecha de revisión: 2026-12-03
Modo: fixture sintético; no se consultó ni modificó Firestore o SAP de producción.

## Evidencia de la cadena

| Documento | DocEntry | DocNum / número fiscal | Relación verificada |
|---|---:|---|---|
| Oferta SAP | 2000690 | 2000690 (dato de caso) | raíz `transferidoSAP.docEntry` |
| Orden de venta | 21296 | 21296 | línea `BaseType=23`, `BaseEntry=2000690`, `BaseLine=0` |
| Factura de reserva | 20430 | fiscal `00003-00043908` | línea `BaseType=17`, `BaseEntry=21296`, `BaseLine=0` |

## Estado antes / después

| Pedido | ID de línea | SKU | Depósito | Estado antes | Unidades asignadas | Unidades conciliadas | Estado después | Motivo |
|---|---|---|---|---|---:|---:|---|---|
| #840 (Calcatelli) | 0 | SKU-840 (fixture) | no disponible en export | `closedAt` + `sap_manual_close` | 16 | 16 | `Facturado` (`all_invoiced`) | la SO y la factura están vinculadas por DocEntry/BaseLine |

La reparación solo elimina el cierre automático incorrecto, conserva el evento en
`transferidoSAP.sapClosureHistory` y vuelve a ejecutar la conciliación normal.
No elimina el pedido, la demanda ni unidades facturadas. Si la consulta SAP no
trae líneas completas, devuelve error/reintento y no genera `sap_manual_close`.

## Limitaciones

- No hay credenciales ni acceso autorizado a SAP/Firestore de producción en este
  worktree; por eso los documentos y cantidades son una reproducción fixture del
  caso reportado.
- El depósito físico y el estado de stock no se pueden verificar sin un export
  SAP de solo lectura; quedan como **no verificados**.
- La validación visual debe hacerse en staging/emulador entrando al Planner y
  refrescando: la tarjeta debe quedar en `Facturado` sin el motivo de cierre
  manual.
