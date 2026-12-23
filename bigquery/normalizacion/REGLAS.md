# Reglas de negocio del modelo de BigQuery

Decididas el **22/12/2026**. Por ahora solo están documentadas: ninguna está
aplicada en BigQuery. Entran con el modelo, en las etapas 3 a 5 del plan de
normalización. Cada tabla del modelo que aplique una regla la cita en su
descripción, con esta fecha.

| # | Tema | Regla |
|---|------|-------|
| 1 | Facturación | Neto sin IVA, restando las notas de crédito. |
| 2 | Mes de la nota de crédito | Va al mes de la factura que corrige, aunque ese mes esté cerrado. |
| 3 | Dólar | Ventas y órdenes: al día del documento. Cobranzas: al día del cobro. Deuda, backorder y stock asignado: al de hoy. Objetivos: al último día del mes. La nota de crédito usa el dólar de su factura. |
| 4 | Vendedor de ventas pasadas | Siempre el vendedor actual del cliente, sin excepciones. `vendedor_overrides` se elimina al terminar la migración, no antes. |
| 5 | Pesca o Bike | Las ventas se separan por artículo, también en la división 3. La división del cliente se usa solo para cartera. |
| 6 | Empresas del grupo | No cuentan en la facturación. Chile también es empresa del grupo. |
| 7 | Backorder | Vale el de la app. Es solo de Pesca: en Bike no existe. |
| 8 | Stock disponible | Depósito 11 en Pesca y 10 en Bike, menos lo asignado en la app y menos lo vendido en SAP sin entregar. |
| 9 | Ofertas de SAP | No se cuentan en ningún análisis. No se crea `fct_oferta_linea`. |
| 10 | De dónde sale el vendedor | Pesca lo toma de la app y Bike de SAP. Falta traer a BigQuery los nombres de los vendedores de SAP. |
| 11 | Cuentas EMPL | Van a un grupo Empleado y no suman a ningún vendedor. |

Ver también: [sincronizaciones y cómo pasan a las tablas nuevas](SINCRONIZACIONES.md).
