# P0 — sobreasignación de stock: evidencia y conciliación de solo lectura

Fecha del reporte: 2026-12-03. Este documento no consulta Firestore ni SAP y no autoriza cambios sobre datos de producción.

## Causa reproducida antes del cambio

`applyRepartoManualCore` leía `app_config/stock_snapshot.asigBySkuApp` dentro de su transacción. En modo activo, `onPedidoWriteRecalcSnapshot` recalcula el agregado después de escribir los pedidos y lo persiste en el documento separado `app_config/stock_snapshot_app`. Por lo tanto, dos repartos podían leer la ausencia del campo, tomarla como cero y cada uno aprobar stock ya comprometido. Leer solamente `stock_snapshot_app` no cierra la carrera: es una proyección asíncrona posterior al write.

Confirmar Pedido tenía otra vía: recorría pedidos abiertos para calcular un breakdown. El recorrido no es un mutex con Reparto, por lo que cerrar sólo una de las dos vías dejaba abierta la otra.

La regresión unitaria `tests/functions/p0-stock-reservation-ledger.test.js` modela 4 unidades libres y dos operaciones concurrentes de 3 (Reparto y Confirmar): exactamente una pasa y el total del libro queda en 3, nunca 6. El mismo archivo cubre varias líneas del SKU, reintento sin delta, SAP ya descontado, liberación y vencimiento, snapshot ausente/vencido y tránsito 12 separado de 11. `tests/functions/p0-stock-reservation-ledger.emulator.test.js` repite la carrera contra Firestore Emulator con los cores reales: Reparto toma 3, Confirmar solicita 3 y el libro termina en 4 con sólo 1 confirmada. No requiere credenciales de producción.

## Prevención implementada

Se agrega `stock_reservation_ledger/{warehouse}--{SKU}` como saldo compartido. Su documento contiene `reservedApp`, `sapDeductedApp`, `active`, `complete`, SKU y depósito. Reparto y Confirmar Pedido leen y actualizan dicho documento en la misma transacción que el pedido. Dos solicitudes del mismo SKU y depósito por lo tanto entran en conflicto de Firestore y se reintentan sobre el saldo actualizado.

La capacidad es:

`disponible neto SAP del depósito - (reservedApp - sapDeductedApp)`.

`sapDeductedApp` sólo puede surgir de una conciliación que pruebe que SAP ya descontó esa reserva. ASIG a confirmado libera la ASIG origen y reserva la línea nueva en una sola transacción: el efecto neto es cero. Una orden SAP no se descuenta otra vez después de una conciliación que la haya marcado como SAP. Un snapshot sin SKU/depósito explícito, sin fecha vigente o sin fuente completa rechaza la nueva reserva con `STOCK_RESERVATION_UNVERIFIABLE`; nunca se asume que las reservas son cero.

Depósito 11 y tránsito 12 usan documentos independientes. Reparto desde tránsito toma solamente el saldo 12; un saldo en 12 no habilita una asignación física en 11.

El control `app_config/stock_reservation_ledger_control.enabled` queda desactivado hasta que se inicialicen todos los saldos. Esto evita cambiar el comportamiento de producción por el merge sin una fuente conciliada. Con el control activo, la ausencia de una fila del libro bloquea en vez de degradar al algoritmo anterior.

Para la fuente real, `source` identifica al escritor SAP derivado, no a SAP literalmente: se admiten `cf-scheduled`, `gha-cron`, `manual-dispatch` y el marcador explícito `SAP`. Ambos sincronizadores sellan `stockSnapshotComplete=true` y `warehouseBreakdownComplete=true` sólo al finalizar la extracción validada. Si falta cualquiera de esos datos, el libro rechaza la nueva reserva.

## Caminos relevados

| Camino | Efecto sobre reserva | Saldo compartido |
| --- | --- | --- |
| `applyRepartoManualCore` | Crea ASIG | Implementado, suma 11 o 12 atómicamente. |
| `commitPedidoCore` | Crea confirmed; CPST mueve ASIG a confirmed | Implementado, misma transacción y delta neto. |
| `updateAsigLineStateCore`, `releaseAsigCore`, `expireAsigLinesTTL` | Libera ASIG | Implementado como delta negativo en el mismo libro. |
| `scanCancelledTransito` | Libera ASIG de tránsito | Integrado en esta PR: delta negativo 12 en la misma transacción que vuelve la línea a BO/cancelled; fila ausente bloquea con `STOCK_RESERVATION_UNVERIFIABLE` cuando el control está activo. |
| `scanDep12ToDep11Transitions` | Mueve reserva 12 a 11 | Integrado en esta PR: delta -12/+11 junto con el cambio `enTransito`; el delta positivo exige fuente SAP completa y vigente. |
| `syncSapOrders` / factura parcial | SAP absorbe una reserva | Sólo la conciliación validada puede aumentar `sapDeductedApp`; evita liberar antes de que SAP lo refleje. |
| `revertSobreAsignadas({ apply:true })` / migración histórica | Libera sólo el excedente que vuelve a BO | Integrado en esta PR con relectura idempotente y delta negativo en la misma transacción; el trigger normal permanece dry-run. |

En consecuencia, todas las rutas de reserva y liberación relevadas compiten por el mismo libro cuando el control está activo. La activación sigue bloqueada hasta completar el bootstrap de saldos y la conciliación SAP; este cambio no habilita el flag ni ejecuta bajas productivas.

## Inicialización, conciliación y rollback

0. Verificar que ambos escritores de `stock_snapshot` conservan una fuente SAP derivada y los marcadores `stockSnapshotComplete=true` / `warehouseBreakdownComplete=true`; un snapshot anterior sin esos marcadores es no verificable.
1. Exportar de SAP, para cada SKU y depósito 11/12: disponible neto, fecha del corte, fuente SAP, completitud, y documentos SO/SQ vigentes con cantidades abiertas/facturadas parciales. Debe conservar explícitamente ceros.
2. Exportar pedidos abiertos de Firestore con `pedidoId`, índice de línea, SKU, `qtyOpen`, estado, `enTransito`, `transferidoSAP`, `confirmedAt`, `asigAt` y cantidades facturadas. Sin esos campos no se calcula `reservedApp`.
3. Generar un plan de solo lectura por `(SKU, depósito)` que separe reservas app no descontadas de SO ya descontadas. Revisar diferencias y recién luego escribir los documentos del libro con `active:true`, `complete:true` y `reservedApp`/`sapDeductedApp` validados.
4. Ejecutar la regresión de concurrencia con el emulador y una corrida staging con Reparto, Confirmar, liberación, vencimiento y tránsito. Sólo entonces habilitar el control. Si falta una fila o SAP está vencido, mantenerlo OFF.
5. Rollback: poner `enabled:false`. No borrar el libro: conservarlo para auditoría y corregir/conciliar antes del próximo intento. Ningún rollback borra pedidos, demanda de cliente ni cantidades facturadas.

## Conciliación de sobreasignadas — solo lectura

En esta validación, una fuente SAP derivada es `cf-scheduled`, `gha-cron`, `manual-dispatch` o `SAP`; junto con `stockSnapshotComplete=true`, `warehouseBreakdownComplete=true` y la fecha vigente constituye evidencia mínima. Esta regla sustituye cualquier referencia anterior a `source=SAP` literal. Ninguna ausencia se convierte en cero.

`revertSobreAsignadas` ahora es dry-run por defecto y exige `source=SAP`, `complete=true`, `warehouseBreakdownComplete=true`, fecha de no más de 30 minutos y una cantidad explícita para depósito 11 en cada SKU. Un cero SAP explícito es válido; ausencia, dato inválido o tránsito mezclado con 11 bloquean toda propuesta. El trigger lo llama sólo con `{ dryRun: true }`.

No hubo acceso a SAP ni Firestore y no se usaron credenciales de producción. Por eso la alerta de 66 unidades y los pedidos indicados son candidatos, no bajas autorizadas:

| Pedido | ID línea | SKU | Depósito | Estado SAP | Unidades asignadas | Unidades respaldadas | Excedente confirmado | Motivo | Clasificación |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| 1047 | no exportado | no exportado | no verificable | sin evidencia | no exportado | no verificable | no calculado | Falta export SAP/Firestore | sin evidencia |
| 1056 | no exportado | no exportado | no verificable | sin evidencia | no exportado | no verificable | no calculado | Falta export SAP/Firestore | sin evidencia |
| 1058 | no exportado | no exportado | no verificable | sin evidencia | no exportado | no verificable | no calculado | Falta export SAP/Firestore | sin evidencia |
| Alerta 03/12: 66 u | no aplicable | varios | no verificable | sin evidencia | 66 candidatas | no verificable | no calculado | La alerta no prueba exceso por línea | falso positivo o sin evidencia |

Si se autoriza un lote futuro, sólo podrá liberar el excedente confirmado a BO, preservando prioridad. Antes de cada write debe releer pedido, línea, estado SAP y libro; si alguno cambió, omitir y recalcular. Nunca elimina pedidos, demanda ni unidades facturadas.
