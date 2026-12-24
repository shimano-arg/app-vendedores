# Etapa 1: baja de objetos sin uso real

Es la etapa 1 del plan de normalización de BigQuery.

**Estado (23/12/2026).** Se aplicó la baja de 21 objetos, en tandas: primero
`firestore_export`, después las vistas de `shimano_app` y al final las tablas.
Después de cada tanda se revisó el historial de BigQuery, de este proyecto y del
de Power BI, y no hubo errores que nombren esos objetos. Quedan pendientes los 2
objetos de `sap_clients` de `shimano_app`, que esperan a que se apague su
exportación. Los `_baja_` se borran después de un cierre de mes completo.

Ese mismo día se desinstaló la exportación `sap-clients-bq` y se dieron de baja
también `shimano_app.sap_clients_raw_raw_changelog` y `sap_clients_raw_raw_latest`.
En total quedaron 23 objetos en `_baja_`.

Antes de la baja se probó el ciclo completo (baja, vuelta atrás y comparación)
con `v_deuda_por_vendedor` y con el par `visits` de `firestore_export`: las dos
quedaron idénticas en definición, opciones y esquema.

## Lista final: 23 objetos

El plan tenía 29. Se sacaron 6 (ver más abajo). Los 2 objetos de `sap_clients`
de `shimano_app` se dan de baja solo después de apagar su exportación.

| Dataset | Objeto | Tipo |
|---|---|---|
| firestore_export | campaigns_raw_raw_changelog, client_applications_raw_raw_changelog, rendiciones_raw_raw_changelog, sap_clients_raw_raw_changelog, visits_raw_raw_changelog | 5 tablas |
| firestore_export | los 5 `*_raw_raw_latest` de esas tablas | 5 vistas |
| wa_agent | master_clientes_sap | tabla |
| shimano_app | _t_cliente_vendedor_map, _tmp_paiva_sep2026, geo_departamentos_ref | 3 tablas |
| shimano_app | v_bo_cumplimiento_cpst, v_bo_cumplimiento_funnel, v_bo_cumplimiento_pedidos, v_bo_cumplimiento_unidades, v_leads_contactos_mensual, v_client_master_perfil, v_deuda_por_vendedor | 7 vistas |
| shimano_app | sap_clients_raw_raw_changelog (tabla) y sap_clients_raw_raw_latest (vista), **después de apagar la exportación** | 2 |

### Sacados de la lista

| Objeto | Por qué |
|---|---|
| v_campanias_evolucion_diaria | Power BI la lee todos los días (TABLERO SAR, dos gráficos). Sus actualizaciones se facturan en otro proyecto y no aparecían en el historial que usó el plan. |
| v_conversion_leads_mensual | Está en el modelo de los dos tableros de Power BI, que la actualizan todos los días. Sigue con el error 5 del plan, que no se arregló porque se iba a dar de baja. |
| v_rendiciones_duplicados | Está en el modelo de los dos tableros de Power BI y se actualiza todos los días. |
| v_inventario_bike_por_warehouse | Está en el modelo de TABLERO BIKE SAR y se actualiza todos los días. |
| wa_agent.bo_snapshot_failures | Es el registro de fallas de la foto de backorder del bot: tiene columnas de validación y se creó junto con esa foto. Tiene 0 filas porque solo se escribe cuando algo falla. El código del bot no está en este repo. |
| shimano_app.campaigns_raw_raw_latest | La mantiene la instancia `campaigns-bq` de la exportación de Firestore, que sigue en uso. Si se borra, la extensión la vuelve a crear con el próximo cambio en una campaña. |

### Cómo se revisó el uso

- **Historial de consultas de 180 días** de este proyecto, buscando cada nombre con y sin comillas invertidas y por las tablas que lee cada consulta.
- **Historial del proyecto con que factura Power BI**, disponible desde el 16/09.
- **Registros de auditoría de acceso a datos de los últimos 30 días.** Cubren las lecturas de tablas facturadas en cualquier proyecto y las lecturas directas. No hubo ninguna fuera de esos dos proyectos.
- **Vistas que leen cada objeto**, en los tres datasets.
- **Código del repo** (app, functions, scripts y workflows). El código del bot no está en el repo.
- **Archivos de los tableros de Power BI** TABLERO SAR y TABLERO BIKE SAR: las tablas de su modelo y de sus gráficos.

Lo único que apareció sobre los 23 objetos fueron consultas de análisis y las
creaciones de las vistas. `v_deuda_por_vendedor` se volvió a crear el 22/12 a
las 15:03 porque el PR #1824 sumó un vendedor nuevo a todas las vistas que
tienen una lista fija de vendedores. No tiene lecturas desde julio.

## Respaldo

`respaldo/` tiene la definición de producción del 23/12/2026:
- de cada vista, la sentencia `CREATE OR REPLACE VIEW` (`<dataset>.<vista>.sql`);
- de cada tabla, su DDL (`.ddl.sql`) y su esquema (`.schema.json`).

## Cómo se aplica y cómo se vuelve atrás

Desde la raíz del repo, con la CLI `bq`. Para revisar el historial de Power BI,
la variable `BQ_PROYECTO_PBI` tiene que tener el proyecto con que factura.

```
python bigquery/etapa1/baja.py revisar        # solo lectura: controles y plan
python bigquery/etapa1/baja.py aplicar        # con el OK
python bigquery/etapa1/baja.py volver         # vuelta atrás de todo
python bigquery/etapa1/baja.py volver --solo shimano_app.v_deuda_por_vendedor
```

**Qué hace `aplicar`.**
1. Las tablas se renombran a `_baja_<nombre>`.
2. Cada vista se recrea como `_baja_<nombre>`. Si leía una tabla de la lista, pasa a leer la tabla `_baja_`, así la copia sigue consultable.
3. Recién entonces se borra la vista original.

Antes de tocar cada objeto, el script controla:
- que su definición siga igual al respaldo;
- que ninguna otra vista lo lea;
- que no tenga datos en el búfer de streaming;
- que nadie lo haya consultado desde el 23/12, en los dos historiales.

**Qué hace `volver`.** Renombra las tablas a su nombre original y compara su
esquema con el guardado. Recrea cada vista desde `respaldo/`, le devuelve la
descripción, el `friendly_name`, las etiquetas y las descripciones de columnas
que tenía (`<vista>.meta.json`),
comprueba que quedó igual y recién después borra la copia `_baja_`.

Las tablas conservan todo con el renombre. Las vistas no tenían permisos
propios ni eran vistas autorizadas de ningún dataset (revisado el 23/12); solo
las 5 de `firestore_export` tenían `friendly_name` y descripciones de columnas.

Las vistas se crean con la API y no con `CREATE VIEW`: el DDL descarta los
comentarios que van antes del `SELECT`, y las vistas de la extensión empiezan así.

Se puede volver a correr si se corta a mitad: lo ya restaurado se saltea, y una
vista recreada que todavía tiene su `_baja_` solo borra la copia.

Los `_baja_` quedan hasta pasar un cierre de mes completo, con los informes
mensuales hechos. Después se borran.

## Apagar la exportación de sap_clients

**Se apagó el 23/12/2026** y después se corrió `baja.py aplicar --sap-clients`.
Las 4 instancias viejas con error de la extensión, entre ellas la de `sap_clients`, se desinstalaron el mismo día.

La colección `sap_clients` de Firestore la sigue usando la app. Lo que se apaga
es solo su copia en BigQuery: `sap_clients_raw_raw_changelog` tiene 10 filas, sin
cambios desde el 26/10, y nadie la lee.

1. Desinstalar la instancia `sap-clients-bq` de la extensión firestore-bigquery-export, con la CLI de Firebase (`firebase ext:uninstall sap-clients-bq`) o desde la consola de Firebase, en Extensiones. Al desinstalarla se borran sus funciones (`ext-sap-clients-bq-*`). La tabla y la vista de BigQuery no se tocan.
2. En el mismo cambio, sacar `sap-clients-bq` de `firebase.json` y borrar `extensions/sap-clients-bq.env`. Si no, un `firebase deploy --only extensions` la vuelve a instalar. El workflow de deploy del repo no despliega extensiones.
3. Opcional: también se puede borrar la instancia vieja con error que apuntaba a la misma colección. No tiene funciones y no escribe nada. (Hecho el 23/12/2026.)
4. Correr `python bigquery/etapa1/baja.py aplicar --sap-clients`. El script comprueba que no quede ninguna instancia activa de `sap_clients` antes de tocar las tablas.

Para volver atrás:
1. Recuperar el `.env` del historial: `git show 91ca3e9b^:extensions/sap-clients-bq.env`.
2. Volver a agregar la instancia a `firebase.json` (`firebase/firestore-bigquery-export@0.3.3`).
3. Reinstalarla con la CLI de Firebase.
4. Correr `baja.py volver --sap-clients --solo shimano_app.sap_clients_raw_raw_changelog shimano_app.sap_clients_raw_raw_latest`.

## Scripts archivados o recortados

Antes de la baja, para que la próxima corrida no reviva lo que se dio de baja:

- `scripts/bq/deploy_client_master_perfil.py` y su `client_master_perfil.sql` → `archive/bq-baja-etapa1/` (creaban v_client_master_perfil).
- `scripts/bq/deploy_cumplimiento_bo.py` y su `cumplimiento_bo.sql` → `archive/bq-baja-etapa1/` (creaban las 4 v_bo_cumplimiento_*).
- `scripts/apply_v_deuda.py`: ya no crea v_deuda_por_vendedor. Sigue creando v_deuda_facturas_detalle, que está en uso.
- `bigquery/views.sql`: se sacaron v_deuda_por_vendedor y v_leads_contactos_mensual.
- `bigquery/etapa0/nueva/v_deuda_por_vendedor.sql`: se borró. El respaldo de la etapa 0 queda en `etapa0/respaldo/`.
- `scripts/apply_v_campanias.py` **no se tocó**: v_campanias_evolucion_diaria sigue en uso.

`tests/unit/etapa1-baja.test.js` falla si un archivo vivo del repo vuelve a
crear una de las vistas dadas de baja.
