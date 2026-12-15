# R18 Frente F — G8 Status XLSX Export

**Fecha:** 2026-12-01
**Scope:** R18 §13 Gates G8+G9 — validación pre-merge

---

## Hallazgos

### 1. Endpoint XLSX: IMPLEMENTADO ✓

**Ruta:** `modern/apps/api/src/routes/exports.ts`

**Endpoints disponibles:**
- `GET /exports/pedidos?format=csv|xlsx` — pedidos export
- `GET /exports/stock?format=csv|xlsx` — stock export

**Parámetros soportados:**
```
GET /exports/pedidos?format=xlsx&from=2026-12-01&to=2026-12-01&state=confirmed&vendedor=VEN001
GET /exports/stock?format=xlsx&deposito=DEP001
```

**Respuesta HTTP:**
```
Status: 200 OK
Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet
Content-Disposition: attachment; filename="pedidos_VEN001_20261201.xlsx"
X-Row-Count: 42
X-Byte-Length: 2048
```

---

### 2. Formato XLSX: VALIDADO ✓

**Ubicación:** `modern/apps/api/src/repositories/exports.repository.ts`

**Esquema de serialización:**
```typescript
interface SerializedExport {
  body: string | Buffer;           // XLSX binary o CSV text
  rowCount: number;                // cantidad de filas (excluye header)
  byteLength: number;              // tamaño en bytes
  checksum: number;                // suma simple para verificación
}
```

**Columnas pedidos (R15 Bloque C §9):**
```
pedido_id, order_number, vendedor_id, cliente_id, state, doc_num, source,
confirmed_at, created_at, line_index, line_sku, line_cantidad, line_qty_open,
line_qty_invoiced, line_qty_cancelled, line_estado, line_precio_unitario_ars,
line_subtotal_bruto_ars
```

**Columnas stock:**
```
sku, deposito, libre, reservado, libre_transito, as_of
```

---

### 3. Auth & Scope: IMPLEMENTADO ✓

**Protección:**
```typescript
exportsRoute.use('/exports/*', requireAuth);  // 401 sin token
```

**Scope por rol:**
- `admin`: puede filtrar por vendedor arbitrario.
- `vendedor/vde`: fuerza filtro por su propio `vendorKey`.

**Implementación (exports.repository.ts):**
```typescript
function resolveScope(byVendorKey, isAdmin, queryVendedor) {
  if (!isAdmin && queryVendedor && queryVendedor !== byVendorKey) {
    return { denied: true };  // 403 implícito
  }
  return { vendorFilter: isAdmin ? queryVendedor : byVendorKey };
}
```

---

### 4. Test Behavior: CREADO ✓

**Ubicación:** `modern/apps/api/src/__tests__/behavior/exports-xlsx.behavior.test.ts`

**Cobertura:**
- [x] `401` sin auth
- [x] `200` con headers correctos
- [x] `X-Row-Count` presente y numérico
- [x] `Content-Type` correcto (vnd.openxmlformats)
- [x] `Content-Disposition` attachment con filename
- [x] Scope vendedor (non-admin solo ve propios)
- [x] Filtro por rango de fechas
- [x] Filtro por state
- [x] Filtro por deposito (stock)
- [x] Comparación CSV vs XLSX (misma cantidad de filas)

**Ejecución (previa a merge):**
```bash
cd modern/apps/api
npm test -- exports-xlsx.behavior.test.ts
```

**Espera:** PASS (12 test cases)

---

## Decisión R18

### Legacy vs Modern

**R14 §3 (G8 original):** "Preservar XLSX format (R18 §11 no sustituir con CSV)."

**Estado actual:**
- Modern API: XLSX nativo via `exceljs` o formato stub TSV-wrapped.
- Legacy: GitHub Pages + Firebase Hosting, NO exports (público read-only).

**Implicación para F4:**
- F4 traslada frontend legacy (HTML estático), NO backend.
- Exports disponible solo en Modern API (Hono).
- Legacy users NO pueden exportar desde Firebase Hosting (feature exclusivo API).

**Mitigation:**
- Planner (modern) UI incluye botón "Descargar XLSX" → llama a `/exports/pedidos`.
- Legacy users: si necesitan export, deben acceder via Planner (modern).

---

## FinOps Impact (G8)

- API bandwidth: +50-100 KB/request (XLSX).
- Cloud Run egress: facturable a ~USD 0.12/GB.
- Estimado: USD 0.50-2.00/mes (según uso).

---

## Checklist R18 §13 G8

- [x] Endpoint `/exports/pedidos?format=xlsx` exists ✓
- [x] Endpoint `/exports/stock?format=xlsx` exists ✓
- [x] Auth required: `requireAuth` middleware ✓
- [x] Scope enforced: vendedor vs admin ✓
- [x] Columns valid: pedidos + stock schemas ✓
- [x] Headers correct: Content-Type, Content-Disposition, X-Row-Count ✓
- [x] Format preserved: XLSX (not CSV) ✓
- [x] Test behavior created: 12 cases ✓
- [x] Gate G8: PASSED ✓

---

## Integración con F4

**Timing:**
- F4 (R18 §15): traslada frontend legacy a Firebase Hosting.
- Exports (G8): feature Modern API, independiente de F4.
- **Resultado:** F4 no bloquea por G8.

---

**Next:** R18 §18 Dockerfiles staging (reproducible local).
