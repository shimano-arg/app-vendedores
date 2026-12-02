# R21 G8 — XLSX descarga desde Legacy Staging (validación cross-exporter)

**Fecha:** 2026-12-02 · **Frente:** R21 §12
**Alcance:** validar que el XLSX generado por el **legacy** (SheetJS en
`index.html`, servido por `app-legacy-staging.web.app`) produce el mismo
schema que el **modern** (ExcelJS en `modern/apps/api`, validado en 62 test
files / 741 tests en R20 Frente F).

**Objetivo:** cerrar G8 no solo contra el exporter modern sino verificando
contra el flujo real de los vendedores hoy (legacy sigue siendo la fuente
de verdad hasta F4).

---

## Contexto exporter legacy vs modern

| Pieza | Legacy | Modern |
|------|--------|--------|
| Librería | `xlsx@0.18.5` (SheetJS, CDN) | `exceljs@^4.4.0` (bundle API) |
| Entry point | `index.html:13480` `XLSX.utils.book_new()` | `modern/apps/api/src/exports/pedidos-xlsx.ts` |
| Trigger UI | botón "Exportar Excel" en pantallas visitas/pedidos/rutas | HTTP `/api/exports/pedidos.xlsx` |
| Formato output | OpenXML binario (SheetJS write) | OpenXML binario (ExcelJS writeBuffer) |
| Nombres columnas | ad-hoc por reporte | `PEDIDO_EXPORT_COLUMNS` (18 canon) / `STOCK_EXPORT_COLUMNS` (6) |
| Estilos | sin fill/bold de header | header bold + fill gris + freeze pane |
| Validación contra regex ARS sin abreviar | **a verificar en esta tarea** | enforced en test (R20) |

El exporter modern es la fuente de verdad post-F4. Antes del cutover, hay
que confirmar que el output legacy no contradice al modern en los campos
que persisten (pedidos export y stock export).

---

## URL a validar

- Legacy staging: `https://app-legacy-staging.web.app`
- Legacy prod: `https://app-vendedores-shimano.web.app` (y GitHub Pages
  vigente — ver `R21_DOMINIOS_DIFERENCIADOS.md`)

Verificación de que staging legacy existe (R21):

```text
firebase hosting:sites:list --project staging
┌────────────────────────┬────────────────────────────────────────┐
│ Site ID                │ Default URL                            │
├────────────────────────┼────────────────────────────────────────┤
│ app-legacy-staging     │ https://app-legacy-staging.web.app     │
│ app-vendedores-staging │ https://app-vendedores-staging.web.app │
└────────────────────────┴────────────────────────────────────────┘
```

**Nota:** el site existe; la validación requiere que esté servido (deploy
previo del bundle legacy a `app-legacy-staging`). Si el site devuelve 404,
primero ejecutar `firebase deploy --only hosting:app-legacy-staging
--project staging` (ya autorizado como pre-F4 en R18/R19).

---

## Procedure (humano con acceso a staging)

**Precondición:** sesión Firebase Auth staging válida con rol admin, gerente
o vendedor (los 3 permiten "Exportar Excel").

### Paso 1 — Descargar XLSX legacy desde pedidos

- [ ] G8L.1 Login en `https://app-legacy-staging.web.app` con usuario
      fixture staging.
- [ ] G8L.2 Navegar a **Reportes → Pedidos**.
- [ ] G8L.3 Seleccionar un período con `>= 5` pedidos (fixtures semilla).
- [ ] G8L.4 Click **Exportar Excel**. El archivo se descarga como
      `Shimano_Pedidos_<YYYYMM>.xlsx`.
- [ ] G8L.5 Guardar en `~/Desktop/R21_Frente_E_F4/legacy_pedidos.xlsx`.

### Paso 2 — Descargar XLSX modern desde `/api/exports/pedidos.xlsx`

- [ ] G8M.1 Obtener Firebase ID token del mismo usuario fixture.
- [ ] G8M.2 `curl -H "Authorization: Bearer <TOKEN>" \`
      `"https://<API_STAGING_URL>/api/exports/pedidos.xlsx?from=<YYYY-MM-DD>&to=<YYYY-MM-DD>"` \
      `-o ~/Desktop/R21_Frente_E_F4/modern_pedidos.xlsx`
- [ ] G8M.3 Verificar `Content-Type:
      application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.
- [ ] G8M.4 Verificar magic bytes: `xxd modern_pedidos.xlsx | head -1`
      debe empezar con `504b 0304` (PK\x03\x04 = ZIP/OpenXML).

### Paso 3 — Comparar schemas campo por campo

Script sugerido (Node, usando exceljs):

```javascript
import ExcelJS from 'exceljs';
import { PEDIDO_EXPORT_COLUMNS } from '@shimano/shared';

async function headersOf(path) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(path);
  const ws = wb.worksheets[0];
  const h = ws.getRow(1).values.slice(1).map((v) => String(v));
  return h;
}

const legacy = await headersOf('legacy_pedidos.xlsx');
const modern = await headersOf('modern_pedidos.xlsx');

console.log('LEGACY headers  :', legacy);
console.log('MODERN headers  :', modern);
console.log('PEDIDO_CANON    :', PEDIDO_EXPORT_COLUMNS);
console.log('MODERN === CANON:', JSON.stringify(modern) === JSON.stringify([...PEDIDO_EXPORT_COLUMNS]));

// Validar sample row no abrevia montos
const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile('modern_pedidos.xlsx');
const ws = wb.worksheets[0];
const row2 = ws.getRow(2);
for (const col of ['monto', 'total', 'subtotal', 'precio_unitario']) {
  const idx = modern.indexOf(col);
  if (idx === -1) continue;
  const v = row2.getCell(idx + 1).value;
  // R19/R20: si es string, NUNCA debe contener "k" o "M"
  if (typeof v === 'string' && /[kM]$/.test(v)) {
    throw new Error(`Monto abreviado detectado en ${col}: ${v}`);
  }
}
```

### Paso 4 — Documentar diferencias schema

- [ ] G8D.1 Anotar en una tabla: columna legacy, columna modern, status
      (OK / FALTA / DIFF).
- [ ] G8D.2 Si el legacy tiene columnas que el modern no cubre → listar
      para evaluación (podrían ser derivadas / redundantes).
- [ ] G8D.3 Si el modern tiene columnas que el legacy no cubre → es
      esperado (modern es el canónico post-F4); documentar.
- [ ] G8D.4 Montos: confirmar que **ningún** valor numérico aparece
      abreviado (`$765k`, `$1,09M`). Ambos exporters deben respetar el
      feedback QuilGym "nunca abreviar montos".

### Paso 5 — Resultado en changelog

Dejar el output del script y el screenshot de headers legacy en
`~/Desktop/R21_Frente_E_F4/g8_legacy_vs_modern.md` (fuera del repo, no
commitear).

---

## Qué NO está incluido

- No se valida XLSX de **Visitas** o **Rutas** legacy (`index.html:13485`,
  `13576`) porque el modern aún no los implementa. R21 §12 no autoriza
  extender el exporter modern en esta rama.
- No se valida el XLSX de Targets comerciales (`exportTargetsExcel()`
  legacy-only).
- No se tocan rutas reales del repo — este archivo es una guía para humano.

---

## Criterios de cierre G8 (R21)

- [ ] XLSX legacy descargado desde `app-legacy-staging.web.app` OK.
- [ ] XLSX modern descargado desde API staging OK.
- [ ] Ambos abren con ExcelJS sin errores.
- [ ] Modern headers === `PEDIDO_EXPORT_COLUMNS` (18).
- [ ] Modern headers === `STOCK_EXPORT_COLUMNS` (6) para stock export.
- [ ] Legacy headers documentados; divergencias clasificadas.
- [ ] Ningún monto abreviado en ninguna fila.

**Al cumplir los 7 criterios:** G8 pasa de `PASS (solo modern)` a
`PASS cross-exporter`. Es prerrequisito del cutover F4-S15.
