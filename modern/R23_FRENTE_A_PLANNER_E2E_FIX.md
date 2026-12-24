# R23 Frente A — Planner E2E 28734 (fix root-cause)

**Fecha**: 2026-12-02
**Rama**: `r23/frente-a-funcional-20-modulos`
**Commit**: `3ad4b66d`
**Referencia**: R23 §5.3 "Fix Planner E2E 28734 — investigar la duplicación real; NO usar `nth(0)`, `first()`, o `h1x2` como workaround cosmético"

## Root-cause investigado

### Hipótesis declarada en el spec (incorrecta)

El spec `apps/web/e2e/mobile-viewport.spec.ts:37-39` tenía:
```ts
// h1 visible en viewport mobile. DragDropBoard emite su propio h1 ademas
// del h1 de PlannerPage; usar .first() para evitar strict mode violation.
await expect(page.locator('h1').first()).toBeVisible();
```

El comentario afirma que `DragDropBoard` emite un `<h1>` adicional, obligando al `.first()` como escape de la strict mode violation de Playwright (que falla si un locator captura más de 1 elemento).

### Investigación R23 §5.3

Verificación directa:

1. `grep -n "<h1" apps/web/app/planner/` → **solo 1 ocurrencia** en todo el tree de Planner: `apps/web/app/planner/page.tsx:124` con texto "Planner Kanban".
2. `grep -n "<h2" apps/web/app/planner/DragDropBoard.tsx` → **1 ocurrencia** (`DragDropBoard.tsx:174`) con el label de columna; es `h2`, NO `h1`.
3. Spec de debug temporal `planner-h1-debug.spec.ts` ejecutado contra la ruta `/planner` y `/planner?dnd=1`:
   - `/planner` → `H1 COUNT: 1`, `H1 TEXTS: ["Planner Kanban"]`
   - `/planner?dnd=1` → `H1 COUNT: 1`, `H1 TEXTS: ["Planner Kanban"]`

**Conclusión**: NO hay duplicación de `<h1>` en runtime. El comentario del spec era factualmente incorrecto (posiblemente heredado de una revisión previa del DragDropBoard).

### Causa real latente

Aunque la duplicación no existe hoy, hay un riesgo latente: `apps/web/app/components/Feedback.tsx:71` renderiza `<h1>{title}</h1>` dentro de `ErrorPanel`. Si Planner entra en el camino de error (`!result.ok`) y la UI exitosa logra co-renderizar brevemente (p.ej. en una hydration race), podría aparecer `h1` duplicado. **Más importante**: el selector `page.locator('h1').first()` era un parche cosmético que ocultaba cualquier regresión futura al introducir un segundo h1 en el mismo árbol.

## Fix aplicado

### 1. `apps/web/app/planner/page.tsx`

Antes:
```tsx
<h1 style={{ fontSize: 24, fontWeight: 700 }}>Planner Kanban</h1>
```

Después:
```tsx
<h1
  data-testid="planner-heading"
  data-page="planner"
  style={{ fontSize: 24, fontWeight: 700 }}
>
  Planner Kanban
</h1>
```

Y para la rama de error:
```tsx
<ErrorPanel
  title="Planner Kanban"              // antes "Planner" — ahora consistente con el h1 exitoso
  ...
  testId="planner-heading-error"      // nuevo
/>
```

### 2. `apps/web/app/components/Feedback.tsx`

Agrega prop `testId` opcional a `ErrorPanel`:
```tsx
export function ErrorPanel({
  ...,
  testId,
}: { ...; readonly testId?: string; }) {
  return (
    <section ...>
      <h1 data-testid={testId}>{title}</h1>
      ...
```

### 3. `apps/web/e2e/mobile-viewport.spec.ts`

Antes:
```ts
await expect(page.locator('h1').first()).toBeVisible();
```

Después:
```ts
const plannerH1 = page.getByTestId('planner-heading').or(
  page.getByTestId('planner-heading-error'),
);
await expect(plannerH1).toHaveCount(1);
await expect(plannerH1).toBeVisible();
```

**Diferencia clave**: `toHaveCount(1)` **falla** si volviera a aparecer un segundo `h1` con alguno de los 2 testids. El selector es determinista y el test actúa como guard rail frente a regresiones.

## Evidencia Playwright PASS

```
pnpm --filter @shimano/web exec playwright test \
  e2e/mobile-viewport.spec.ts e2e/planner.spec.ts \
  --project=e2e-stub-auth --reporter=list
```

Resultado:
```
✓  1 e2e\mobile-viewport.spec.ts:26:3 iPhone 13 viewport: /planner renderiza h1 + al menos 1 columna
✓  2 e2e\mobile-viewport.spec.ts:51:3 Pixel 5 viewport: /pedidos renderiza listado
✓  3 e2e\mobile-viewport.spec.ts:63:3 manifest.json disponible (PWA)
✓  4 e2e\mobile-viewport.spec.ts:71:3 viewport meta tag en <head>
✓  5 e2e\planner.spec.ts:23:3  GET /planner devuelve board con 5 columnas
✓  6 e2e\planner.spec.ts:34:3  GET /planner/list devuelve data flat
✓  7 e2e\planner.spec.ts:43:3  UI /planner renderiza Kanban
✓  8 e2e\planner.spec.ts:51:3  NEGATIVO: sin auth /planner redirige (middleware)

  8 passed
```

## Restricciones R23 §5.3 respetadas

- NO se usó `nth(0)`, `first()`, o `h1x2` como workaround cosmético.
- El fix es **semántico** (testid determinista) + **defensive** (`toHaveCount(1)` que falla si reaparece la duplicación).
- Se preservó la estructura semántica: 1 `<h1>` único por página (regla a11y WCAG 1.3.1).
- Los `<h2>` de DragDropBoard por columna siguen siendo h2 (jerarquía correcta).

## Archivos modificados

- `modern/apps/web/app/planner/page.tsx` — +9/-2 líneas
- `modern/apps/web/app/components/Feedback.tsx` — +3/-1 líneas
- `modern/apps/web/e2e/mobile-viewport.spec.ts` — +9/-3 líneas

Commit: `3ad4b66d — R23 Frente A — fix Planner E2E 28734 (h1 duplicación, testid determinista)`
