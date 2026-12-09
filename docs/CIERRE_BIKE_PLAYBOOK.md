# Cierre de rentabilidad Bike — Playbook

Fecha: 2026-12-09
Owner: Mariano
Scope: `v_rentabilidad_bike`, `costo_snapshot_semanal`, workflow
`snapshot-avgprice-sl.yml`, tablero Power BI "Rentabilidad Bike".

Este documento **no sustituye a los comentarios del SQL**: es un playbook
operativo. Describe (1) cómo probar el fix TLS antes del merge, (2) cómo
verificar el aviso ante fallo / snapshot faltante, y (3) qué cambiar en
Power BI para que el tablero diga "Cierre incompleto" sin perder ventas.

---

## 1. Test del certificado contra SAP SL desde el runner (sin escribir en BQ)

El workflow soporta `workflow_dispatch` con input `dry_run=true`. Ese modo:

- Hace `configure_session_verify(session)` (usa `SL_CA_BUNDLE`).
- Hace POST `/b1s/v1/Login` — **si el cert falla, aborta aquí**.
- Hace GET `/b1s/v1/SQLQueries('AVGPRICE_BQ')` — segundo touch al cert.
- Si la SQLQuery existe (status 200), hace `GET /SQLQueries('X')/List` con
  `odata.maxpagesize=1000` y lista todas las filas.
- Imprime el SQL que **ejecutaría** y sale. **No hace DELETE ni INSERT.**

Procedimiento para validar el fix sobre esta rama sin mergear:

```bash
# Desde tu máquina:
gh workflow run snapshot-avgprice-sl.yml \
  --ref fix/snapshot-bike-cierre-tls \
  -f dry_run=true

# Esperar ~30 segundos y revisar:
gh run list --workflow=snapshot-avgprice-sl.yml --limit=1
gh run view <run_id> --log 2>&1 | grep -E 'SL|verify|login|list|DRY_RUN'
```

Resultado esperado si el cert valida OK:

```
[SL] verify SSL usando CA bundle custom: functions/certs/godaddy_bundle.pem
[login] HTTP 200
[sqlquery] AVGPRICE_BQ YA EXISTE en SAP
[list] Preference-Applied: odata.maxpagesize=1000
[list] skip=0: devolvio 1000 filas (acumulado 1000)
...
[fetch] TOTAL filas SL: ~6300
[check] con AvgPrice > 0: ~6300
[check] items unicos: ~6300
[DRY_RUN] NO ejecuta BQ. SQL que se ejecutaria: BEGIN TRANSACTION; ...
```

Si el cert vuelve a fallar aparecería:

```
SSLError: [SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed:
  self-signed certificate in certificate chain
```

y el job sale con exit 1 (y se crea un issue — ver §2).

**Nada toca BigQuery ni Firestore.** La única escritura posible sería la
creación de `AVGPRICE_BQ` si no existiera en SAP, pero `dry_run=true`
también suprime ese POST (ver `ensure_sqlquery_exists(dry_run=True)`).

---

## 2. Verificación del aviso

El workflow tiene dos mecanismos de aviso:

### 2.a Aviso cuando el job **falla** (traceback / exit != 0)

Implementado en este PR. Step `if: failure()` con `gh issue create`:

- Labels: `snapshot-avgprice-sl`, `ci-failure`.
- Título: `[snapshot-avgprice-sl] FAILURE en YYYY-MM-DD`.
- Cuerpo: link al run, commit, fallas conocidas (SSL, 401, 404).

Procedimiento para verificar la implementación sin forzar un fallo real:

1. Confirmar `permissions.issues: write` en el workflow.
2. Confirmar que las labels `snapshot-avgprice-sl` y `ci-failure` existen
   en el repo (crear si faltan: `gh label create snapshot-avgprice-sl`,
   `gh label create ci-failure`).
3. Hacer un dispatch de prueba controlada: rama separada con un commit
   trivial que fuerce exit != 0 (por ejemplo, `sys.exit(99)` al inicio
   del `main()`), correrlo con `workflow_dispatch`, verificar que el
   issue aparece. **Revertir el commit después.**
4. Mejor camino (menos invasivo): esperar al próximo run scheduled
   (lunes 15/12 04:00 UTC). Si el fix TLS falló por cualquier razón, el
   issue se crea automáticamente. Si el job pasa, la ejecución queda
   trackeada por el run exitoso.

### 2.b Aviso cuando el **snapshot esperado no llega** (el job NO corrió, o corrió pero no hay fila)

**Pendiente** — no incluido en este PR porque requiere un workflow
separado y aún no hay OK para deploys. Plan:

- Nuevo workflow `monitor-cierre-bike.yml`, schedule semanal (lunes 12:00
  ART).
- Ejecuta un SELECT contra `v_cierre_rentabilidad_bike_status` filtrando
  los últimos 3 meses con `estado_calendario = 'MES_CERRADO_SIN_SNAPSHOT'`.
- Si hay filas, crea issue con label `cierre-bike-sin-snapshot` listando
  los meses afectados.
- Idempotencia: antes de crear, chequear si ya existe un issue abierto
  con ese label y commentar en lugar de duplicar.

Mientras tanto, la vista `v_cierre_rentabilidad_bike_status` sirve como
"pull monitoring": cualquiera que abra el tablero PBI ve el estado del
cierre vigente.

---

## 3. Cambios requeridos en Power BI (sin escribir en el tablero vivo aún)

**La vista `v_cierre_rentabilidad_bike_status` todavía no está conectada
al modelo PBI.** Hasta que no se aplique §3.a, el tablero sigue mostrando
el margen basado sólo en `v_rentabilidad_bike` (que puede verse normal
aunque haya costos NULL — exactamente el engaño que este PR quiere
evitar).

### 3.a Agregar la vista al modelo semántico

En Power BI Desktop:

1. **Transform data → New source → Google BigQuery**.
2. Navegar a `app-vendedores-shimano` → `shimano_app` →
   `v_cierre_rentabilidad_bike_status`.
3. Renombrar la tabla a `CierreBikeStatus`.
4. Columnas (verificar que vengan tipadas):
   - `anio_contable` (INT), `mes_contable` (INT), `mes_start` (DATE)
   - `snapshot_week_esperado` (DATE)
   - `snapshot_rows_en_esa_semana` (INT), `snapshot_fuente_principal` (TEXT)
   - 16 columnas de buckets (4 bucket × 4 métricas: líneas/líneas_cc/
     venta/venta_cc)
   - `estado_calendario` (TEXT con 4 valores)

### 3.b Clave de relación

`CierreBikeStatus` no tiene `doc_date` directo. Se relaciona con
`v_rentabilidad_bike` por `anio_contable + mes_contable`. Opciones:

- **Clave compuesta**: crear columna calculada en ambas tablas
  `mes_key = anio_contable * 100 + mes_contable` y relacionar por esa.
- **Relación simple**: si ya existe una tabla `Calendario` con `mes_key`,
  usarla como puente (modelo estrella).

### 3.c Medidas DAX a agregar

```dax
-- Umbrales editoriales: Mariano + Finanzas los acuerdan.
UmbralCobLineasFact = 0.99
UmbralCobVentaFact  = 0.95

-- Coberturas separadas sobre el bucket Facturas-Producto.
CobLineasFactProd =
    DIVIDE(
        SUM(CierreBikeStatus[lineas_fact_prod_con_costo]),
        SUM(CierreBikeStatus[lineas_fact_prod_total])
    )

CobVentaFactProd =
    DIVIDE(
        SUM(CierreBikeStatus[venta_fact_prod_con_costo]),
        SUM(CierreBikeStatus[venta_fact_prod_total])
    )

-- Estado interno para decidir visibilidad.
CierreOK =
    VAR Estado = SELECTEDVALUE(CierreBikeStatus[estado_calendario])
    RETURN IF(
        Estado = "MES_CERRADO_CON_SNAPSHOT"
            && [CobLineasFactProd] >= [UmbralCobLineasFact]
            && [CobVentaFactProd]  >= [UmbralCobVentaFact],
        TRUE, FALSE
    )

-- Etiqueta para mostrar en card arriba del margen.
EtiquetaCierre =
    SWITCH(
        SELECTEDVALUE(CierreBikeStatus[estado_calendario]),
        "MES_CERRADO_CON_SNAPSHOT",
            IF([CierreOK], "Cierre completo", "Cierre incompleto — cobertura baja"),
        "MES_CERRADO_SIN_SNAPSHOT", "Cierre incompleto — snapshot no cargado",
        "MES_ABIERTO",             "Mes abierto — valores provisorios",
        "SIN_FACTURAS",            "Sin facturas en el período",
        BLANK()
    )

-- Margen oficial: BLANK() cuando el cierre no es confiable.
-- Esto es lo que REEMPLAZA a la medida de margen existente.
MargenOficialARS =
    IF([CierreOK], [MargenARS_existente], BLANK())
```

### 3.d Cambios en visuales

- **Visuales de ventas**: se mantienen igual. `v_rentabilidad_bike[venta_neta_ars]`
  no cambia. Las ventas siempre se muestran.
- **Visuales de margen**: reemplazar la medida que hoy muestra margen por
  `[MargenOficialARS]`. BLANK() en Power BI se oculta automáticamente.
- **Card nuevo "Estado cierre"**: muestra `[EtiquetaCierre]`. Ubicarlo
  arriba del margen.
- **Card "Snapshot"**: `SELECTEDVALUE(CierreBikeStatus[snapshot_fuente_principal])`
  y `SELECTEDVALUE(CierreBikeStatus[snapshot_rows_en_esa_semana])` para
  diagnóstico rápido.
- **Visual nuevo "Códigos institucionales"**: tabla con
  `lineas_fact_inst_total`, `venta_fact_inst_total` para que Finanzas
  vea qué quedó afuera del cierre por no tener costo (típicamente ING_*,
  ENV_*). Nota al pie: *"Estos códigos no tienen costo cargado; Finanzas
  valida si corresponde excluirlos."*

### 3.e Auditoría previa al cambio

Antes de reemplazar la medida de margen, validar en DAX Studio que
**ninguna medida existente** aplica `IFERROR(..., 0)` o `+ 0` sobre
`costo_finanzas_ars`. Buscar las cadenas:

- `costo_finanzas_ars`
- `IFERROR`
- `COALESCE`

Si alguna medida convierte NULL a 0, corregirla a `BLANK()` o
`DIVIDE(..., ..., BLANK())`.

### 3.f Validación

Probar cambiando el filtro de mes:
- **oct-2026** → margen visible, etiqueta "Cierre completo",
  `CobLineasFactProd ≈ 100%`, `CobVentaFactProd ≈ 99.9%`.
- **nov-2026** → margen oculto (BLANK), etiqueta "Cierre incompleto —
  snapshot no cargado", card snapshot muestra "0 filas, fuente NULL".
  Ventas siguen visibles.
- **dic-2026** → etiqueta "Mes abierto — valores provisorios". Margen
  visible pero marcado como provisorio (opcional: formato diferente).

---

## Referencia rápida de archivos

| Archivo | Rol |
|---|---|
| `bigquery/views/v_rentabilidad_bike.sql` | Vista principal (sin cambios en este PR) |
| `bigquery/views/v_cierre_rentabilidad_bike_status.sql` | **Nueva** vista hermana, aditiva |
| `scripts/snapshot_avgprice_sl.py` | Carga semanal + guards (TLS, transacción, coverage) |
| `scripts/sl_ca_bundle.py` | Helper TLS compartido (ya existía desde 30-nov) |
| `functions/certs/godaddy_bundle.pem` | Bundle CA (ya existía) |
| `.github/workflows/snapshot-avgprice-sl.yml` | Workflow semanal + aviso en failure |
| `tests/python/test_snapshot_avgprice_sl.py` | **Nuevos** 11 tests unitarios |
| `docs/CIERRE_BIKE_PLAYBOOK.md` | **Este documento** |
