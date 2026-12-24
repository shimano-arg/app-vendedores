# ADR — Reconstruccion del cierre de rentabilidad Bike nov-2026

**Fecha**: 2026-12-10
**Estado**: Propuesto (dry-run) / Ejecutado (post-OK) — actualizar al ejecutar.
**Autores**: Mariano (owner) + Admin (confirmacion de estabilidad de costos).

## Contexto

El workflow `snapshot-avgprice-sl.yml` fallo tres lunes seguidos
(23/11, 30/11, 07/12/2026) con `SSLError: self-signed certificate in
certificate chain` contra el SAP SL. La vista
`v_rentabilidad_bike` necesita un snapshot en
`snapshot_week_start = 2026-12-07` (primer lunes post fin de mes) para
cerrar noviembre. Finanzas no cargo la planilla Paiva mensual
(`paiva_import_nov2026`). Resultado: noviembre quedo con
`estado_calendario = MES_CERRADO_SIN_SNAPSHOT`, 100% de las lineas
FACT_PROD sin costo, ~862M ARS sin margen calculado.

El fix TLS esta disponible desde el merge del PR #1710 (uso de
`SL_CA_BUNDLE`), pero no retrofecha: un snapshot escrito hoy con fecha
2026-12-07 reflejaria el AvgPrice **de hoy**, no el de la semana de
cierre.

## Decision

Reconstruir el snapshot del 2026-12-07 con el AvgPrice **vigente** al
momento de extraccion, usando una fuente diferenciada que la vista
reconozca pero sin hacerse pasar por el cierre oficial de Finanzas ni
por el snapshot automatico semanal.

### Base de la decision

Admin confirmo el 2026-12-10 que los costos de SAP para Bike **no
cambiaron desde el cierre de noviembre**. Bajo esa condicion, el
AvgPrice vigente es una aproximacion valida al AvgPrice que hubiera
registrado un snapshot ejecutado el 2026-12-07.

### Fuente diferenciada

`cost_source = 'oitm_avg_price_reconstruido_nov2026_<yyyymmdd>'`
donde `<yyyymmdd>` = fecha real de extraccion ART.

Propiedades:

- Matchea `LIKE 'oitm_avg_price%'` -> la vista
  `v_rentabilidad_bike` la reconoce (CTE `css_cierre_dedup`
  filtra por ese prefijo).
- **NO** matchea `LIKE 'oitm_avg_price_sl%'` -> el DELETE de limpieza
  del workflow normal (`snapshot_avgprice_sl.py::build_sql`) NO la
  toca. El job automatico semanal es seguro y no interfiere.
- **NO** matchea `LIKE 'paiva_import%'` -> no se hace pasar por el
  cierre oficial de Finanzas.
- Prioridad `ELSE` en el CASE del CTE (`= 99`). Como la semana
  2026-12-07 no tiene otra fuente, es el unico row de esa semana y
  gana. Si en el futuro Finanzas carga `paiva_import_nov2026`, la
  vista lo prefiere automaticamente (prioridad 1).

### snapshot_at preservado

`snapshot_at = CURRENT_TIMESTAMP()` -> queda la fecha real de la
extraccion registrada en la fila, diferenciable del `snapshot_at` del
snapshot 2026-11-16 (timestamp cuando corrio el job normal).

### Idempotencia

El DELETE pre-INSERT filtra por `cost_source LIKE
'oitm_avg_price_reconstruido_nov2026_%'` + `snapshot_week_start =
2026-12-07`. Si se corre el script dos veces, la segunda corrida borra
la carga de la primera y la recarga sin duplicar.

## Alternativas descartadas

1. **Usar `paiva_import_nov2026_reconstruido`**: matchearia prioridad
   1 en la vista, pero se mezclaria con el espacio de cost_source que
   Finanzas usa para su planilla oficial. Semanticamente incorrecto.
2. **Usar `oitm_avg_price_sl_20261207`**: matcheria exactamente el
   patron que el DELETE del workflow normal borra. Un dispatch futuro
   con `--fecha 2026-12-07` (retroactivo) borraria la reconstruccion.
   Inseguro.
3. **Esperar a que Finanzas cargue Paiva**: era la opcion anterior.
   Admin confirmo que no es necesario para noviembre; los costos no
   cambiaron.
4. **Cargar la lista 11 como costo**: ya se evaluo y descarto
   (0/1327 exactos vs Paiva sep-2026, ver comentarios en
   `v_rentabilidad_bike.sql`).

## SQL de carga

```sql
BEGIN TRANSACTION;

DELETE FROM `<PROJECT_ID>.shimano_app.costo_snapshot_semanal`
WHERE snapshot_week_start = DATE '2026-12-07'
  AND cost_source LIKE 'oitm_avg_price_reconstruido_nov2026_%';

INSERT INTO `<PROJECT_ID>.shimano_app.costo_snapshot_semanal`
  (snapshot_week_start, snapshot_at, item_code, cost_avg_ars, cost_source)
SELECT
  DATE '2026-12-07',
  CURRENT_TIMESTAMP(),
  t.item_code,
  t.cost_avg_ars,
  'oitm_avg_price_reconstruido_nov2026_<yyyymmdd>'
FROM UNNEST([
  STRUCT('SKU001' AS item_code, 1234.56 AS cost_avg_ars),
  ...
]) AS t;

COMMIT TRANSACTION;
```

(SQL completo generado por el script en runtime; ver reporte
`reporte-reconstruccion/reporte_simulacion.md` del dry-run.)

## SQL de revert

Borra **solo** esta reconstruccion. No afecta otros snapshots.

```sql
DELETE FROM `<PROJECT_ID>.shimano_app.costo_snapshot_semanal`
WHERE snapshot_week_start = DATE '2026-12-07'
  AND cost_source LIKE 'oitm_avg_price_reconstruido_nov2026_%';
```

Despues del revert, `v_cierre_rentabilidad_bike_status` vuelve a
reportar `MES_CERRADO_SIN_SNAPSHOT` para noviembre y Power BI vuelve
a ocultar el margen.

## Validacion esperada

Post-ejecucion:

1. `SELECT * FROM v_cierre_rentabilidad_bike_status WHERE
   anio_contable = 2026 AND mes_contable = 11` debe mostrar
   `estado_calendario = MES_CERRADO_CON_SNAPSHOT` y
   `snapshot_fuente_principal LIKE 'oitm_avg_price_reconstruido%'`.
2. `SELECT COUNT(*), SUM(venta_neta_ars) FROM v_rentabilidad_bike
   WHERE doc_date BETWEEN '2026-11-01' AND '2026-11-30'` no debe
   cambiar: la carga es solo de costos, no toca facturas ni NCs.
3. Cobertura de lineas y venta por bucket (FACT_PROD, FACT_INST,
   NC_PROD, NC_INST) debe pasar los umbrales editoriales
   (99% lineas / 95% venta sobre FACT_PROD).
4. Power BI debe mostrar en el card de estado algo como
   "Cierre reconstruido — 2026-12-10" cuando la fuente principal
   empiece con `oitm_avg_price_reconstruido_`. Esto requiere
   extender la medida DAX `EtiquetaCierre` (ver seccion siguiente).

## Cambio PBI requerido (fuera de este PR)

Agregar un caso a la medida `EtiquetaCierre` que distingue el cierre
reconstruido del normal:

```dax
EtiquetaCierre =
    VAR Estado = SELECTEDVALUE(CierreBikeStatus[estado_calendario])
    VAR Fuente = SELECTEDVALUE(CierreBikeStatus[snapshot_fuente_principal])
    VAR EsReconstruido = LEFT(Fuente, 32) = "oitm_avg_price_reconstruido_nov"
    RETURN SWITCH(
        TRUE(),
        Estado = "MES_CERRADO_CON_SNAPSHOT" && EsReconstruido,
            "Cierre reconstruido (base: AvgPrice SAP, confirmado Admin)",
        Estado = "MES_CERRADO_CON_SNAPSHOT",
            "Cierre completo",
        Estado = "MES_CERRADO_SIN_SNAPSHOT",
            "Cierre incompleto",
        Estado = "MES_ABIERTO",
            "Mes abierto (provisorio)",
        Estado = "SIN_FACTURAS", "",
        BLANK()
    )
```

Y la medida `MargenOficialARS` se mantiene igual: el gate sigue siendo
`CierreOK = TRUE`. El margen se muestra; la etiqueta aclara el origen.

## Riesgos y mitigaciones

| Riesgo | Mitigacion |
|---|---|
| El AvgPrice cambio entre 16/11 y hoy sin que Admin lo supiera | El dry-run computa diffs vs snapshot 2026-11-16 (`|diff| >= 1%`) y las lista. Review con Admin antes de `--execute`. |
| Un re-run accidental duplica la carga | Idempotente por diseno: DELETE pre-INSERT filtrado a la fuente reconstruida. |
| Un dispatch futuro del workflow normal con `--fecha 2026-12-07` pisa la reconstruccion | El DELETE del normal filtra `LIKE 'oitm_avg_price_sl%'`. Mi cost_source no matchea ese patron. Seguro. |
| Finanzas carga `paiva_import_nov2026` tarde | La vista prefiere prioridad 1 (Paiva) sobre prioridad 99 (reconstruida). Transicion automatica. |
| Se pierde el registro de "fue reconstruido" | `cost_source` y `snapshot_at` quedan en la fila; PBI puede detectar con la medida DAX propuesta. |

## Referencias

- `scripts/reconstruir_cierre_nov2026.py` — codigo de extraccion + carga.
- `.github/workflows/reconstruir-cierre-nov2026.yml` — dispatch manual.
- `tests/python/test_reconstruir_cierre_nov2026.py` — tests.
- `bigquery/views/v_rentabilidad_bike.sql` — vista principal.
- `bigquery/views/v_cierre_rentabilidad_bike_status.sql` — vista de estado.
- `docs/CIERRE_BIKE_PLAYBOOK.md` — playbook general.
- PR #1710 (fix TLS). PR #1711 (fix check_coverage_regression).
