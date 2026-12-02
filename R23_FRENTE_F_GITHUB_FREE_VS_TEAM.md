# R23 Frente F — GitHub Free vs Team (NO contratar automáticamente)

**Fecha:** 2026-12-02 · **Scope:** R23 §17.2 — verificar capacidades
reales del plan vigente; NO contratar Team automáticamente.

## Estado actual del org `shimano-arg`

Datos obtenidos vía `gh api orgs/shimano-arg`:

```json
{
  "login": "shimano-arg",
  "plan": {
    "name": "free",
    "space": 976562499,
    "private_repos": 10000,
    "filled_seats": 3,
    "seats": 0
  },
  "private_repos": 0,
  "owned_private": 0,
  "public_repos": 1,
  "disk_usage": 163717
}
```

**Plan:** Free · **Seats llenos:** 3 (Mariano + 2 bots/colaboradores) ·
**Repos privados:** 0 · **Repos públicos:** 1 (`app-vendedores`) · **Disk
usage:** 163 MB.

## Capacidades por plan — verificación oficial

Fuente: [GitHub Features overview](https://github.com/pricing) y
`gh api` inspection.

### Repositorios privados

| Plan | Repos privados | Límite |
|------|----------------|--------|
| Free | Ilimitados (3 colaboradores por repo privado) | 3 collaborators/privado |
| Team | Ilimitados | 2.000 colaboradores por repo |
| Enterprise | Ilimitados | unlimited |

**Conclusión:** Free alcanza para privatizar `app-vendedores` **si** el
equipo de colaboradores del repo privado es **≤ 3**. En este repo hoy
colaboradores (fuera de bots) son Mariano + 1-2 developers → **viable**.

### Rulesets

| Plan | Rulesets en repos públicos | Rulesets en repos privados |
|------|---------------------------|---------------------------|
| Free | Sí (sin límite) | **Sólo repos públicos** |
| Team | Sí | **Sí también en privados** |
| Enterprise | Sí | Sí + custom properties |

**Conclusión CRÍTICA:** si `app-vendedores` pasa a privado en Free,
**perdemos los Rulesets activos** (como el "Protect main" con ID
`17562241` que verificamos). Esto rompería R21/R22/R23 Frente D
(ruleset.enforcement). Required status checks dejan de aplicarse.

Verificado hoy: el ruleset "Protect main" está `enforcement: active`
porque el repo es público en Free.

### Required status checks

| Plan | Public | Private |
|------|--------|---------|
| Free | Sí | Sólo vía branch protection legacy (limitada) |
| Team | Sí (vía Rulesets o branch protection) | Sí |

**Conclusión:** mismo problema. Branch protection legacy sobrevive en
Free privado pero sin la UX ni las features de Rulesets (merge queues,
required deployment env, custom policies).

### Protección de ramas

| Plan | Limitaciones en private |
|------|------------------------|
| Free | Sólo protección básica (require PR, require review, no force) |
| Team | Protección completa + merge queue + required deployment |

### Secret scanning y Code scanning

| Plan | Public | Private |
|------|--------|---------|
| Free | Activo | **Secret scanning: NO disponible en Free privado** (sólo GHAS) |
| Team | Activo | Sólo con GHAS add-on (US$ 21/user/mes) |

**Conclusión:** si pasamos a privado en Free, **perdemos secret scanning**.
Hoy en el repo público está activo (verificable en Settings → Code
security and analysis).

### Costos — tabla oficial 2026

| Plan | Precio base | Precio por seat | Mínimo mensual |
|------|-------------|-----------------|---------------|
| Free | US$ 0 | — | 0 |
| Team | US$ 4/seat/mes | US$ 4 | US$ 4 (1 seat) |
| Enterprise Cloud | US$ 21/seat/mes | US$ 21 | varía (compromiso anual) |

Para `shimano-arg` con 3 seats llenos → Team saldría **US$ 12/mes = US$ 144/año**.

## ¿Se puede privatizar en Free sin romper nada?

| Feature | ¿Se pierde en Free privado? | Impacto |
|---------|-----------------------------|---------|
| Rulesets activos | **SÍ** | Required checks dejan de bloquear PRs |
| Secret scanning | **SÍ** | Credenciales commiteadas no se detectan |
| Dependabot | NO (sigue funcionando) | OK |
| GH Actions | NO (2.000 min/mes gratis en Free privado) | OK (medir consumo primero) |
| GH Pages | **SÍ** | GH Pages no funciona en repos privados Free (sí en Team) |
| CODEOWNERS | NO (funciona) | OK |
| Branch protection básica | NO | OK (pero sin Rulesets UX) |

**Showstoppers reales**:

1. **Rulesets** → pérdida de enforcement activo (`anti-admin-merge-detector.yml`
   depende del ruleset).
2. **GH Pages** → requisito DIFERENTE: hoy GH Pages es el canal de
   producción comercial (R23 §16.4 lo preserva). Si privatizamos en Free
   **sin** F5 ejecutado (= sin que Firebase Hosting sea la URL comercial
   definitiva), **rompemos la app** para los vendedores.
3. **Secret scanning** → pérdida de detección de secrets.

## Recomendación R23

### Opción A — Mantener Free + público

- **Costo:** 0.
- **Trabajo:** ninguno (status quo).
- **Riesgo:** repo público permanece visible. Compliance Shimano global
  puede objetar esto en una auditoría.

### Opción B — Pasar a Team ($12/mes) + privatizar post-F4

- **Costo:** US$ 144/año (3 seats; bumpable a 5 por US$ 240/año).
- **Trabajo:** upgrade plan vía Settings, configurar seats.
- **Ganancia:** privatizamos sin perder Rulesets, secret scanning ni la
  posibilidad de reactivar GH Pages si hiciera falta como fallback.
- **Recomendable:** **SÍ, si F5 se aprueba**.

### Opción C — Pasar a Free privado (ahorro máximo, pérdida de controles)

- **Costo:** 0.
- **Trabajo:** privatizar + reconfigurar branch protection legacy.
- **Pérdida:** Rulesets, secret scanning, GH Pages (= app comercial).
- **Recomendable:** **NO**. Viola Gate 6 + Gate 10 del F5 checklist.

## Decisión R23 (sin autorizar compra)

**R23 no contrata Team.** Documenta la necesidad para que Mariano decida:

- Si F5 se quiere ejecutar → habilitar Team ($12/mes) **antes** del
  pase a privado.
- Si F5 se posterga indefinidamente → mantener Free + público (status
  quo).

## Próximos pasos humanos (si se decide Team)

1. Navegar a `https://github.com/organizations/shimano-arg/billing/plan`.
2. Upgrade a Team (US$ 4/seat/mes).
3. Confirmar que los 3 seats actuales están asignados a usuarios reales
   (no bots con token de servicio — esos no consumen seat).
4. Re-verificar Rulesets post-upgrade: `gh api repos/shimano-arg/app-vendedores/rulesets`
   → "Protect main" sigue `active`.
5. Dejar correr 48h en plan Team sin privatizar para medir si rompe algo.
6. Si todo OK → recién entonces proceder a privatización (Gate 11 F5).

## No se contrata automáticamente

- R23 §17.2 prohíbe contratar automáticamente.
- R23 §14 "NO contratar GitHub Team" es una restricción dura.
- Este análisis existe **sólo** para informar a Mariano. La decisión es
  suya y debe quedar por escrito.
