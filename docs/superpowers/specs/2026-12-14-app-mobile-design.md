# Versión para celular: diseño

**Intención.** Que los vendedores trabajen cómodos desde el celular, con una
experiencia estilo Apple en cada sección. La versión de computadora no cambia,
ni tampoco los datos, las reglas o los permisos.

## Enfoques

1. **Adaptar la app actual (elegido).** Capa solo para `max-width: 768px` sobre
   la misma app. Se publica por etapas y reutiliza permisos y lógica.
2. Otra app aparte. Descartado: duplica reglas de negocio y permisos.

## Decisiones

- Barra inferior con nombres: Inicio, Pedidos, Crear, Stock y Clientes.
- Una sección por pantalla, título grande y regreso a Inicio. El botón "atrás"
  del teléfono cierra la ventana abierta o vuelve a Inicio.
- Las ventanas suben desde abajo. Controles de 44 px o más; tablas como tarjetas.
- Cada acceso usa el botón existente como origen: hereda permiso y contador.
- El Dashboard sigue oculto para vendedores.

## Etapas

1. Inicio, barra inferior y base común (v1660).
2. Tomar pedidos, Pedidos en espera y Estado de pedidos.
3. Stock, Backorder, Stock asignado y Planner.
4. Clientes, Cartera, Master Clientes, Visitas y Contactos.
5. Rendiciones, Dashboard, Notificaciones, Reparto y administración.

## Código

`src/domains/mobile-shell.js` (comportamiento), `styles/mobile.css` (estilos) y
`tests/unit/mobile-shell.test.js`.
