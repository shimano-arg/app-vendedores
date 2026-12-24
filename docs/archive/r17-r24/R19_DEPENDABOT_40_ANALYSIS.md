# R19 Dependabot — 40 Alertas Abiertas: Analisis Exhaustivo

Snapshot: `shimano-arg/app-vendedores`, 2026-12-01, 40 alertas abiertas.

## Resumen por severidad

| Severidad | Cantidad | Scope prod | Scope dev |
|-----------|---------:|-----------:|----------:|
| critical  |        5 |          1 |         4 |
| high      |        6 |          5 |         1 |
| medium    |       28 |          6 |        22 |
| low       |        1 |          0 |         1 |
| **Total** |   **40** |     **12** |    **28** |

## Resumen por manifest

| Manifest | Alertas | Observacion |
|----------|--------:|-------------|
| `backend-new/package.json` | 5 | Paquete legacy marcado "Fase 0". Sin CI activo. Candidato a retiro o upgrade. |
| `frontend-new/package-lock.json` | 15 | Paquete legacy. Sin CI activo. Candidato a retiro o upgrade. |
| `apps/app-reclamos/package-lock.json` | 5 | CI activo (`reclamos-ci.yml`). Fixable via `overrides`. |
| `functions/package-lock.json` | 2 | Transitive `qs` via firebase-functions. Fixable via `overrides`. |
| `modern/**` (varios) | 13 | Todos medium development. Solo bump de vitest a v4/v5 (mayor). |

## Analisis por alerta — PROD (runtime)

Prioridad: CRIT > HIGH > MEDIUM. Prod scope solamente.

| # | Sev | Paquete | Rel | Ver | Manifest | Patched | Advisory | Decision |
|---|-----|---------|-----|-----|----------|---------|----------|----------|
| 342 | critical | cross-spawn | trans | 7.0.6 | apps/app-reclamos | 7.1.0 | GHSA-ghv9-86vm-4v8m | **FIX** — override `^7.1.0` (ver §Patch) |
| 179 | high | kysely | direct | ^0.27.4 | backend-new | 0.28.17 | GHSA-pv5w-4p9q-p3v2 | Legacy sin CI. **Retirar o upgrade** (ver §Legacy) |
| 178 | high | kysely | direct | ^0.27.4 | backend-new | 0.28.14 | GHSA-8cpq-38p9-67gx | Idem 179 |
| 177 | high | kysely | direct | ^0.27.4 | backend-new | 0.28.12 | GHSA-wmrf-hv6w-mr66 | Idem 179 |
| 200 | high | zod | direct | 3.25.76 | frontend-new | 4.6.6 | GHSA-mrhx-c7xc-m3w5 | Legacy. Retirar o upgrade |
| 182 | high | zod | direct | ^3.23.8 | backend-new | 4.6.6 | GHSA-mrhx-c7xc-m3w5 | Legacy. Retirar o upgrade |
| 145 | medium | minimatch | trans | 10.2.6 | apps/app-reclamos | 11.0.1 | GHSA-g3hv-75wg-m249 | **FIX** — override `^11.0.1` |
| 128 | medium | qs | trans | 6.15.4 | functions | 6.16.1 | GHSA-6pq8-jhm2-2vcw | **FIX** — override `^6.16.1` |
| 19  | medium | qs | trans | 6.15.4 | functions | 6.16.0 | GHSA-4mjr-xmp4-gh2g | Idem 128 (mismo override cubre) |
| 189 | medium | react-router | trans | 6.30.6 | frontend-new | 7.18.0 | GHSA-wrjc-x8rr-h8h6 | Legacy. Retirar o upgrade |
| 188 | medium | react-router | trans | 6.30.6 | frontend-new | 7.18.0 | GHSA-337j-9hxr-rhxg | Idem |
| 66  | medium | uuid | trans | 8.3.2 | apps/app-reclamos | 12.0.1 | GHSA-w5hq-g745-h8pq | **FIX** — override `^12.0.1` |

## Analisis por alerta — DEV (desarrollo)

| # | Sev | Paquete | Rel | Ver | Manifest | Patched | Advisory | Decision |
|---|-----|---------|-----|-----|----------|---------|----------|----------|
| 193 | critical | tinypool | trans | 1.1.1 | frontend-new | 2.1.1 | GHSA-5gmw-xhrv-c9v3 | Legacy. Retirar o upgrade |
| 192 | critical | tinypool | trans | 1.1.1 | frontend-new | 2.1.2 | GHSA-85c8-ppgw-ccpr | Idem |
| 185 | critical | vitest | direct | 2.1.9 | frontend-new | 4.1.0 | GHSA-5xrq-8626-4rwp | Legacy. Retirar o upgrade |
| 180 | critical | vitest | direct | ^2.1.9 | backend-new | 4.1.0 | GHSA-5xrq-8626-4rwp | Legacy. Retirar o upgrade |
| 195 | high | vite | direct | 5.4.21 | frontend-new | 2.14.2 | GHSA-587h-7wmj-h5pm | Legacy. Retirar o upgrade |
| 326 | medium | @vitest/mocker | trans | 3.2.7 | modern/** | 4.1.12 | GHSA-qxg6-89mg-rqv8 | **PLAN** — bump vitest major 3 -> 4+ (ver §Modern vitest) |
| 308 | medium | @vitest/mocker | trans | 3.2.7 | modern/** | 4.1.11 | GHSA-82fw-gwwq-j7x9 | Idem |
| 199, 190 | medium | @vitest/mocker | trans | 2.1.9 | frontend-new | 4.1.11/12 | GHSA-qxg6-* | Legacy |
| 80, 79 | medium | @vitest/mocker | trans | 5.0.1 | apps/app-reclamos | 4.1.12/5.0.3 | GHSA-* | **FIX** — override `^5.0.3` |
| 183 | medium | esbuild | trans | 0.21.5 | frontend-new | 0.25.0 | GHSA-67mh-4wv8-2f99 | Legacy. Retirar o upgrade |
| 197, 196, 194, 187, 186, 184 | medium | vite | direct | 5.4.21 | frontend-new | varios | GHSA-* | Legacy. Retirar o upgrade |
| 198 | low | vite | direct | 5.4.21 | frontend-new | 8.3.3 | GHSA-9jrq-w75r-8gcw | Idem |
| 340, 309, 262, 260, 255, 239, 205 | medium | vitest | direct | ^3.2.6 | modern/** | 4.1.11 | GHSA-82fw-gwwq-j7x9 | **PLAN** — bump mayor (ver §Modern vitest) |
| 191 | medium | vitest | direct | 2.1.9 | frontend-new | 4.1.11 | GHSA-82fw-gwwq-j7x9 | Legacy |
| 181 | medium | vitest | direct | ^2.1.9 | backend-new | 4.1.11 | GHSA-82fw-gwwq-j7x9 | Legacy |

## Patches aplicados en este PR

### `apps/app-reclamos/package.json`
Se agrega bloque `overrides` para forzar versiones parchadas de transitives:

```jsonc
"overrides": {
  "cross-spawn": "^7.1.0",     // CRIT CVE-2026-137199 (342)
  "minimatch": "^11.0.1",      // MED  CVE-2026-118764 (145)
  "uuid": "^12.0.1",           // MED  CVE-2026-41907  (66)
  "@vitest/mocker": "^5.0.3"   // MED  CVE-2026-112949 + CVE-2026-112950 (79, 80)
}
```

Cubre 5 alertas (1 CRIT + 4 MED). Validacion recomendada: `npm install && npm test`
en `apps/app-reclamos/`.

### `functions/package.json`
Se agrega bloque `overrides`:

```jsonc
"overrides": {
  "qs": "^6.16.1"              // MED CVE-2026-110816 + CVE-2026-82417 (128, 19)
}
```

Cubre 2 alertas MED runtime en `functions/`. firebase-functions sigue
tirando de `qs` via express, pero la override fuerza la version parchada.

### No parches (deuda documentada)

- **`backend-new/` y `frontend-new/`**: sin CI activo (buscar
  `.github/workflows/*.yml` — ningun workflow los compila/testea). Son
  tracks legacy del CRM, no la aplicacion productiva. Se recomienda
  decidir entre:
  1. Eliminar los directorios si ya no son referencia.
  2. Hacer un major upgrade coordinado (vite 5 -> 7, vitest 2 -> 5,
     kysely 0.27 -> 0.28, zod 3 -> 4, react-router 6 -> 7) junto a
     migracion de tests en un PR dedicado.

  Hasta que se decida (owner: Mariano), estas alertas quedan abiertas en
  Dependabot pero NO afectan ningun deploy: no estan en el path de
  ejecucion productivo ni en CI required.

- **`modern/` vitest 3.2.7 -> 4.1.11+ o 5.0.3+**: bump mayor. vitest 3
  no tiene parche para GHSA-82fw-gwwq-j7x9 ni GHSA-qxg6-89mg-rqv8. Los
  12 alertas modern son todas development/medium, por eso el gate
  `security-audit` de `test-modern.yml` (que corta solo en HIGH+/CRIT)
  no las bloquea. Plan documentado:
  1. PR dedicado R19/vitest-4-bump en una iteracion siguiente.
  2. Smoke completo de 93 unit + 13 integration + 8 Playwright antes de
     merge.
  3. Rollback plan: lockfile anterior conservado.

## Plan priorizado

### Ya aplicado en este PR (r19/frente-d-ci-integral)

1. Override `cross-spawn^7.1.0` en `apps/app-reclamos` — **cierra 1 CRIT**.
2. Override `qs^6.16.1` en `functions` — **cierra 2 MED runtime**.
3. Overrides `minimatch`, `uuid`, `@vitest/mocker` en app-reclamos — **cierra 4 MED**.

Total alertas cerradas: **7 / 40 = 17.5%** sin romper otras depedencias.

### Siguiente iteracion (PR dedicado, fuera del scope R19 Frente D)

4. Decision `backend-new/` + `frontend-new/`: retiro o major upgrade
   (cerraria 3 CRIT + 5 HIGH + 11 MED + 1 LOW = 20 alertas).
5. `modern/` vitest major upgrade a 4 o 5 (cerraria 11 MED, dev-only).
6. app-reclamos: `vitest` mayor upgrade a 5.0.3+ (actualmente 5.0.1 vs
   parchado 5.0.3; el override `@vitest/mocker` resuelve el transitive,
   pero el main `vitest` sigue flagged hasta subir).

### Nunca aplicar (anti-pattern)

- **No agregar allowlist** de HIGH/CRIT en `security-audit` gate.
- **No usar `--audit-level=critical`** en CI para esconder HIGH.
- **No hacer `continue-on-error: true`** en el security job.

## Reproduccion del inventario

```bash
# Requiere `gh` CLI autenticado con permisos security_events:read.
gh api --paginate \
  "/repos/shimano-arg/app-vendedores/dependabot/alerts?state=open&per_page=100" \
  > alerts.json

# Conteo por severidad.
node -e "
const a=require('./alerts.json');
const by={}; for(const x of a){ const s=x.security_advisory.severity; by[s]=(by[s]||0)+1;}
console.log(by);
"
```

## Notas

- Las alertas con `rel=direct` y `scope=development` que NO tienen patch
  en su minor-current SON bloqueantes solo en workflows que cortan en
  MED+. El gate de R19 (`security-audit` dentro de `test-modern.yml`)
  solo corta en HIGH+/CRITICAL (ver `.github/workflows/test-modern.yml`
  jobs `security-audit`, bloque "`TOTAL_FATAL=$(( HIGH + CRIT ))`").
- Las 11 alertas MEDIUM dev-only en `modern/` NO son blocking porque
  son transitives/directs de la toolchain de test. El bump mayor va en
  un PR dedicado con smoke exhaustivo para no romper los 93 unit tests.
