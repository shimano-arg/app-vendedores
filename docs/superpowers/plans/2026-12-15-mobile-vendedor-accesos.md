# Accesos del vendedor en el celular: diseño y plan

**Objetivo:** que el vendedor use en el celular Planner, Stock asignado, Backorder y
Dashboard con el alcance de sus propios clientes, sin permisos de administración.

**Alcance:** solo hasta 768px. Computadora, admin, gerente y el perfil restringido de
cobranzas no cambian.

## Enfoques

1. **Elegido:** clase `m-vde` en `body` (vendedor sin perfil restringido) + reglas en
   `styles/mobile.css`. No toca permisos de computadora y reacciona al ancho.
2. Cambiar `display` en `applyRolePermissions`: descartado, afecta tabletas de 769 a 900px.
3. Abrir `firestore.rules` para que el vendedor escriba `repartoHistory`: descartado,
   permitiría cambiar también el stock asignado.

## Comportamiento

| Pantalla | Vendedor en el celular |
|---|---|
| Planner | Igual que admin, sin Config ni sincronización manual |
| Stock asignado | Visible, sin +/−, eliminar ni crear pedido |
| Backorder | Visible, solo +/− sobre líneas en backorder; sin eliminar ni generar |
| Reparto | Sin cambios: no se ve; reglas solo admin/gerente |
| Dashboard | Común, solo avance y campañas; sin accesos al Dashboard de Ventas |

El +/− llama a `adjustBackorderCF({ pedidoId, sku, delta })`. El servidor exige rol
vendedor sin perfil restringido, `assignedVendorUid` igual al usuario, pedido abierto,
`delta` 1 o −1 y línea `BO` con `qtyOpen > 0`. Subir no exige stock libre: es demanda, no
reserva. Nunca toca líneas `ASIG` ni `confirmed`. Deja registro en `repartoHistory`.

## Límites conocidos

- La lista de espera se sigue leyendo completa: el stock disponible descuenta las reservas
  de todos. El Planner muestra solo las propias.
- Las reglas actuales permiten al vendedor escribir `lines` de pedidos propios. Cerrarlo
  requiere migrar otras pantallas al servidor y queda fuera de este cambio.

## Tareas

- [x] 1. `functions/core/adjust-backorder-core.js` + `adjustBackorderCF` (prueba:
  `tests/functions/adjust-backorder-core.test.js`)
- [x] 2. `index.html` y `styles/mobile.css`: clase, accesos y solo lectura (prueba:
  `tests/unit/mobile-vendedor.test.js`)
- [x] 3. Versión, build, pruebas completas y revisión en Chrome a 390px con datos ficticios

## Puntos de revisión

- Dos toques o dos usuarios a la vez: la transacción suma ambos cambios.
- Pedido reasignado a otro vendedor con la pantalla abierta: rechazo sin escribir.
- Bajar la última unidad: pide confirmación y cancela solo esa línea.
- Mismo SKU en backorder y asignado: solo cambia la línea en backorder.
- Función aún no publicada o sin conexión: mensaje claro, sin escritura directa.
