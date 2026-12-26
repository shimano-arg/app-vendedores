# Etapa 3: dimensiones y tablas de asignación (`shimano_model`)

**En borrador: nada de esto está creado en BigQuery.**

- El SELECT de cada tabla vive en `functions/modelo/<tabla>.sql`: es la única copia. La lista, con clave, descripción y fuentes, está en `functions/core/modelo-core.js`.
- `modeloBqCF` mira cada 5 minutos la fecha de las fuentes (sin leer datos) y rearma solo las tablas con una fuente nueva o con el SQL cambiado. Al cambiar el día las rearma todas.
- Antes de reemplazar una tabla controla la nueva: clave única, sin claves vacías y sin perder más del 5 % de las filas. Si falla, queda la anterior y la corrida figura con error. Las tablas con `puedeAchicarse` no llevan freno de filas: ahí la gente borra desde la app.
- **Se rearman enteras a propósito:** son catálogos chicos cuya fuente en SAP también se recarga entera. Comparar fila por fila leería lo mismo.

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
