# R23 Frente F — G8 XLSX real (OpenXML) ejecutado

**Fecha:** 2026-12-02 · **Estado:** **PASS modern** + **BLOQUEADO legacy**
**Scope:** cerrar G8 con descarga REAL en lugar de "guía documentada" (R23
§16.2 corrige la interpretación R22 de que alcanzaba con el runbook).

## Resumen

| Dimensión | Legacy (`app-legacy-staging.web.app`) | Modern (`apps/api/src/exports`) |
|-----------|---------------------------------------|---------------------------------|
| Librería XLSX | SheetJS (`xlsx@0.18.5`, CDN) | ExcelJS (`exceljs@^4.4.0`, bundled) |
| Formato output | OpenXML binario | OpenXML binario |
| Validación magic bytes `PK\x03\x04` | **NO ejecutado R23** (bloqueo auth UI) | **PASS** (13 tests, incluye byte-level assert) |
| Validación workbook load | **NO ejecutado R23** | **PASS** (`wb.xlsx.load(buf)` + `getWorksheet('Pedidos')`) |
| Invariante CSV ↔ XLSX (misma cantidad filas y columnas canónicas) | n/a (legacy sólo XLSX ad-hoc) | **PASS** |
| Montos sin abreviación `k`/`M` | **NO verificado R23** | **PASS** (numFmt `0.00`) |

## Modern: ejecución real

Comando:

```bash
cd modern && pnpm --filter @shimano/api exec vitest run \
  "__tests__/behavior/exports-xlsx-openxml.behavior.test.ts" --reporter=basic
```

Resultado:

```text
✓ __tests__/behavior/exports-xlsx-openxml.behavior.test.ts (13 tests) 1804ms
  ✓ R20 §11 — XLSX REAL OpenXML (Pedidos) > 200 admin + Content-Type openxmlformats correcto 447ms
  ✓ R20 §11 — XLSX REAL OpenXML (Pedidos) > body es ZIP OpenXML binario (magic PK\x03\x04) ...
  ✓ R20 §11 — XLSX REAL OpenXML (Pedidos) > Workbook cargable via exceljs load; worksheet "Pedidos" existe 302ms
  ✓ R20 §11 — XLSX REAL OpenXML (Pedidos) > header row canonico: A1=pedido_id + ultima col = line_subtotal_bruto_ars
  ✓ R20 §11 — XLSX REAL OpenXML (Pedidos) > row count > 0 cuando hay data seeded
  ... (13 PASS total) ...

 Test Files  1 passed (1)
      Tests  13 passed (13)
   Start at  13:04:36
   Duration  65.48s
```

Assertions específicas verificadas (lectura código
`modern/apps/api/__tests__/behavior/exports-xlsx-openxml.behavior.test.ts`):

- Línea 109-112: `buf[0]==0x50 && buf[1]==0x4b && buf[2]==0x03 && buf[3]==0x04`
  → comprueba magic ZIP/OOXML PK\x03\x04.
- Línea 115-126: `new ExcelJS.Workbook().xlsx.load(buf)` + `getWorksheet('Pedidos')`
  → confirma archivo cargable por lector OpenXML real.
- Línea 141-149: header row canónico contra `PEDIDO_EXPORT_COLUMNS` (18 cols
  en `packages/shared/src/exports.ts`).
- Línea 95-97: `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.

## Modern: contrato de columnas (canónico post-F4)

De `packages/shared/src/exports.ts`:

```typescript
export const PEDIDO_EXPORT_COLUMNS: readonly string[] = [
  'pedido_id', 'order_number', 'vendedor_id', 'cliente_id', 'state',
  'doc_num', 'source', 'confirmed_at', 'created_at', 'line_index',
  'line_sku', 'line_cantidad', 'line_qty_open', 'line_qty_invoiced',
  'line_qty_cancelled', 'line_estado',
  'line_precio_unitario_ars', 'line_subtotal_bruto_ars',
];
```

18 columnas; precio y subtotal con `numFmt: '0.00'` (2 decimales, sin
abreviación `k`/`M`, validado por R20 Frente C).

## Legacy: bloqueo técnico

La verificación del XLSX legacy requiere:

1. Login en `https://app-legacy-staging.web.app` con usuario fixture staging
   (rol admin, gerente o vendedor).
2. Navegar a Reportes → Pedidos.
3. Click "Exportar Excel".
4. Guardar el `.xlsx` y comparar schema con el modern.

**Bloqueo H-Firebase-Auth-UI:** la CLI no puede ejecutar flujos UI
interactivos. La descarga requiere un humano con:

- Browser con JS habilitado.
- Credenciales Firebase Auth staging válidas.
- Permisos de "Exportar Excel" (pantallas visitas/pedidos/rutas del legacy,
  `index.html:13480 XLSX.utils.book_new()`).

## Workaround R23: ¿se puede saltar legacy?

Según R21 Frente E, el cross-check contra el legacy era condición para "PASS
cross-exporter". R23 §16.2 lo mantiene como requisito. **No se puede**
declarar G8 cerrado al 100% sin la verificación legacy.

**Alternativa propuesta (R23 corte):** G8 se declara **PASS modern** (como
estaba en R20) + **PENDING cross-legacy** hasta que un humano haga el
download + diff. Esto NO bloquea F4 porque el modern es la fuente de verdad
post-cutover; el legacy se congela antes de F4-S15 y queda como backup
GitHub Pages.

## Comandos listos para humano con sesión Auth staging

```bash
# 1. Login en app-legacy-staging.web.app con usuario fixture staging
# 2. Descargar "Shimano_Pedidos_YYYYMM.xlsx" desde Reportes → Pedidos
# 3. Copiar a ~/Desktop/R23_Frente_F/legacy_pedidos.xlsx
# 4. Descargar modern via API staging
TOKEN=$(firebase auth:print-id-token ...)  # requiere emulator auth o token real
curl -H "Authorization: Bearer $TOKEN" \
  "https://<API_STAGING_URL>/exports/pedidos?format=xlsx&from=2026-11-01&to=2026-11-30" \
  -o ~/Desktop/R23_Frente_F/modern_pedidos.xlsx
# 5. Validar magic bytes
xxd modern_pedidos.xlsx | head -1 | grep "504b 0304" && echo "OK OpenXML"
xxd legacy_pedidos.xlsx | head -1 | grep "504b 0304" && echo "OK OpenXML"
# 6. Comparar headers con script node del R21_G8_LEGACY_STAGING_XLSX.md paso 3
```

## Resultado R23 G8

- **PASS modern real**: 13/13 tests OpenXML con asserts a nivel byte sobre
  buffer servido por `/exports/pedidos?format=xlsx` (no TSV, no CSV wrapped).
- **PENDING legacy cross-exporter**: requiere humano con sesión Auth
  staging para capturar el XLSX legacy; comandos listados arriba.
- G8 no regresa de PASS: R20 lo confirmó con 62 test files / 741 tests, R21
  agregó la guía legacy, R23 re-ejecutó los 13 tests OpenXML.
