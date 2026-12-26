# Etapa 3: dimensiones y tablas de asignación (`shimano_model`)

**En borrador: nada de esto está creado en BigQuery.**

- El SELECT de cada tabla vive en `functions/modelo/<tabla>.sql`: es la única copia. La lista, con clave, descripción y fuentes, está en `functions/core/modelo-core.js`.
- `modeloBqCF` mira cada 5 minutos la fecha de las fuentes (sin leer datos) y rearma solo las tablas con una fuente nueva o con el SQL cambiado. Al cambiar el día las rearma todas.
- Antes de reemplazar una tabla controla la nueva: clave única, sin claves vacías y sin perder más del 5 % de las filas. Si falla, queda la anterior y la corrida figura con error. Las tablas con `puedeAchicarse` no llevan freno de filas: ahí la gente borra desde la app.
- **Se rearman enteras a propósito:** son catálogos chicos cuya fuente en SAP también se recarga entera. Comparar fila por fila leería lo mismo.

## Tablas que se editan a mano
`map_vendedor_alias`, `map_provincia_alias`, `map_cliente_vendedor_decision`, `map_zona_regla`, `map_producto_regla` y `map_tienda_cliente`. Se siembran una vez desde los objetos de hoy y la función solo las lee. **El repo es público:** los clientes asignados a mano se leen de la vista actual y nunca se escriben acá.

## Vendedor, provincia y zona de un cliente
- **Vendedor** (`map_cliente_vendedor`), primera condición que se cumple: decisión a mano, empresa del grupo, cuenta EMPL, la app en Pesca (alta aprobada y después maestro), SAP en Bike. Tiene una fila por cliente y división (`PESCA` o `BIKE`): los de división 3 tienen dos (decidido el 25/12/2026). Si una de las dos no da un vendedor, queda `A_DEFINIR`.
- En `dim_cliente`, `vendedor_pesca_key` y `vendedor_bike_key` son para las ventas, según el artículo. `vendedor_key` es el único vendedor del cliente; si tiene dos distintos, es `A_DEFINIR`. **Falta decidir cuál usa la cartera en ese caso.**
- Una persona, una clave: la de la app o, si no la usa, `SAP_<código>`. Los códigos 19 y -1 son `SIN_ASIGNAR`.
- **Provincia:** alta de la app, maestro de la app, SAP.
- **Zona:** reglas de `v_dim_zona_cliente`, sin cambios (decidido el 25/12/2026). Usa el vendedor de Pesca.

Para listar los clientes a definir: `SELECT card_code FROM shimano_model.map_cliente_vendedor WHERE vendedor_key = 'A_DEFINIR'`. Se resuelven con una fila en `map_cliente_vendedor_decision`.

## Orden para crearlas (cada paso con su OK)
0. Tener la etapa 2 completa en producción: varias tablas leen `shimano_stg`.
1. `00_dataset.sql`.
2. Las siembras `sembrar_*.sql`, si las hay: una sola vez.
3. `node bigquery/etapa3/sql.mjs simular <tabla>` para ver el control sin crear nada.
4. Desplegar `functions:modeloBqCF`: crea las tablas en su primera corrida.
5. `node bigquery/etapa3/sql.mjs control <tabla>` para cada una.

## Vuelta atrás
- **Una tabla:** sacarla de `MODELOS`, desplegar y correr su `<tabla>_vuelta_atras.sql`.
- **Todo:** `app_config/feature_flags.modelo_bq_disabled = true` y correr todas. En esta etapa nadie lee `shimano_model`.
- **Si el freno del 5 % corta una baja real:** borrar la tabla con su vuelta atrás; la corrida siguiente la crea con las filas nuevas.

## Pendiente antes de que alguien la lea
- La función escribe su resultado solo en el registro. La fila en el Panel de Control (`src/pure/sync-status.js`) cambia la app: va con una versión.
- El nombre de los depósitos no está en BigQuery y `es_habil` no descuenta feriados.
- `dim_vendedor` necesita `sap_sales_persons_raw`, que crea otro PR.
- `vendor_overrides` (reasignar por zona en la app) gana sobre el alta en el servidor, pero vive solo en Firestore: el modelo no la ve.
- `app_altas` se actualiza cada 60 minutos: una reasignación de vendedor tarda eso en llegar.
- `dim_cliente` no agrega los clientes que solo están en documentos; hoy es uno, solo en cobros. Se resuelve en la etapa 4.
- Las empresas del grupo se leen de la vista `dim_intercompany`. Antes de darla de baja (etapa 6) hay que pasar esa lista a una tabla.
- `dim_producto` guarda precio y costo en la moneda de SAP (`precio_lista_moneda`): convertirlos ahí haría que cambien todos los días. En Pesca SAP no informa el costo en dólares.
- 34 artículos solo están en documentos, no en el maestro. Se resuelven en la etapa 4.
- `dim_lead` no trae el departamento de `v_leads_detalle`: el mapa lo necesita antes de la etapa 5.
