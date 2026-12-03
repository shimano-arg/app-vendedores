# R24 P5.H — QA paridad visual + visual regression

Framework de QA para certificar paridad visual entre el app legacy
(`index.html`) y el modern Next.js App Shell (R24 P5.B/C/D/E), más un
spec de visual regression automatizado con baselines versionados.

Alcance: **solo scaffolding de QA**. No modifica código de módulos ni
backend. La ejecución masiva la corre Mariano localmente o el CI.

## Contenido

- `modern/scripts/capture-ui-screenshots.ts` — script Playwright para
  captura determinística de las 21 rutas modernas en 2 viewports.
- `modern/apps/web/e2e/visual-regression.spec.ts` — spec Playwright con
  `toHaveScreenshot()` + soft assertions.
- `modern/apps/web/playwright.config.ts` — proyectos `visual-desktop` y
  `visual-mobile`.
- `MATRIZ.md` — tabla paridad `ruta × viewport × estado`.

## Precondiciones

Levantar staging local completo:

```bash
pnpm staging:local
```

Esto arranca:

- Postgres (seed sintético R24 P6).
- API Hono en `:3001`.
- Next.js en `:3000`.
- Firebase Auth Emulator en `127.0.0.1:9099`.

Verificar que los tres responden:

```bash
curl -fsS http://localhost:3000/ > /dev/null && echo web OK
curl -fsS http://localhost:3001/health > /dev/null && echo api OK
curl -fsS http://127.0.0.1:9099/ > /dev/null && echo emulator OK
```

Si alguno falla, los specs se **skipean** (no fallan).

## Correr captura determinística

```bash
# desde la raíz del repo o modern/
pnpm tsx modern/scripts/capture-ui-screenshots.ts
```

Variables opcionales:

- `PLAYWRIGHT_BASE_URL` (default `http://localhost:3000`)
- `PLAYWRIGHT_API_URL`  (default `http://localhost:3001`)
- `PLAYWRIGHT_EMULATOR_HOST` (default `127.0.0.1:9099`)
- `PLAYWRIGHT_EMAIL_PREFIX` (default `mariano-r24-v2`)
- `PLAYWRIGHT_PASSWORD` (default generado timestamp-based; **no
  hardcodeado**).
- `PLAYWRIGHT_OUT_DIR` (default
  `modern/docs/paridad-visual/moderno`).

**El password se genera dinámicamente en cada corrida**; nunca se
persiste en disco.

Salida:

```
modern/docs/paridad-visual/moderno/
├── desktop/
│   ├── login.png
│   ├── root.png
│   ├── inicio.png
│   └── ... (21 archivos)
└── mobile/
    ├── login.png
    ├── root.png
    └── ... (21 archivos)
```

## Correr visual regression (comparación contra baseline)

```bash
# primera vez: generar baseline (snapshots inexistentes)
pnpm --filter @shimano/web exec playwright test visual-regression \
  --project=visual-desktop --update-snapshots

pnpm --filter @shimano/web exec playwright test visual-regression \
  --project=visual-mobile --update-snapshots

# corridas subsiguientes: comparar
pnpm --filter @shimano/web exec playwright test visual-regression \
  --project=visual-desktop
pnpm --filter @shimano/web exec playwright test visual-regression \
  --project=visual-mobile
```

El HTML report queda en `modern/apps/web/playwright-report/`.

Tolerancias actuales (ajustables en el spec):

- `maxDiffPixels: 150` por snapshot.
- `threshold: 0.2` por pixel.

Las comparaciones usan **soft assertions**: un diff reporta pero no
aborta la suite completa.

## Actualizar baselines

Cuando un cambio intencional de UI invalida los baselines:

```bash
pnpm --filter @shimano/web exec playwright test visual-regression \
  --update-snapshots
```

Hacer commit de los nuevos PNG bajo
`modern/apps/web/e2e/visual-regression.spec.ts-snapshots/` **solo si el
cambio visual es aprobado** (code review + aprobación de producto).

## Integración CI

En CI, los proyectos `visual-desktop` y `visual-mobile` se pueden
disparar cuando:

1. Hay un PR que toca `modern/apps/web/app/**` o
   `modern/apps/web/src/components/**`.
2. `pnpm staging:local` levantó OK en el runner (healthchecks pasan).

El workflow sugerido:

```yaml
- run: pnpm staging:local-headless &
- run: ./scripts/wait-for-ports.sh 3000 3001 9099
- run: pnpm --filter @shimano/web exec playwright test visual-regression
  continue-on-error: true  # soft assertions
- uses: actions/upload-artifact@v4
  with:
    name: playwright-report
    path: modern/apps/web/playwright-report
```

No bloquea merge (es informativo). Se escala a required status check
cuando Mariano apruebe los baselines iniciales.

## Convenciones de nombre

- Screenshots capturados por `capture-ui-screenshots.ts`:
  `<out>/<viewport>/<slug>.png` donde `<slug>` es la última parte de
  la ruta (ej. `/stock-asignado` → `stock-asignado.png`, `/` → `root.png`).
- Baselines del spec: Playwright decide el path automáticamente, bajo
  `e2e/visual-regression.spec.ts-snapshots/<spec-title>-<project>.png`.

## No cubierto (PENDING_HUMAN)

- Captura paralela del **legacy** (`index.html`) — requiere
  credenciales Firebase productivas que el agente no tiene. Mariano
  corre la contraparte legacy manualmente y pega los PNGs en
  `modern/docs/paridad-visual/legacy/<viewport>/<slug>.png`.
- Diff legacy vs moderno pixel-a-pixel — sale del alcance de esta
  tarea (requiere herramienta de visual diff tipo Argos/Chromatic).
- Multi-rol: hoy el spec corre solo con admin (`adminContext`). Si en
  un futuro queremos capturar permisos efectivos por rol, duplicar el
  spec cambiando el fixture de contexto.

## Cambios desde baseline R24 P5.B

Baseline de la rama: `main @ 21c488df` (R24 P7). Los PRs #1642/#1643/
#1644 pueden agregar nuevos módulos (p. ej. `/mapa` viene en #1644).
Si al correr el spec `/mapa` da 404, el soft assert reporta y la
matriz se marca `PENDING_MERGE`.
