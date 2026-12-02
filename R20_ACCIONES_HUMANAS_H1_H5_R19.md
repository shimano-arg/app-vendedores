# R20 Acciones Humanas H1-H5 — Consolidación R19

**Fecha:** 2026-12-01
**Frente:** R20 Frente F §13
**Alcance:** mapa de referencia entre los H1-H5 acordados en R19 y el
splitting Firebase/GitHub de R20. Consolida pendientes en un solo lugar.

---

## Mapa R19 → R20

| R19 (paso único por tema) | R20 Firebase | R20 GitHub | Comentario |
|---------------------------|--------------|------------|-----------|
| R19 H1 Firebase Auth domains | **H1F** | — | Mismo pre-check; R20 agrega screenshot requirement. |
| R19 H2 reCAPTCHA Enterprise | **H2F** | — | Mismo paso; R20 aclara delay 5-10 min. |
| R19 H3 Google Maps referrers | **H3F** | — | Sin cambios de alcance. |
| R19 H4 Secrets staging | **H4F** | — | Condicional a G9 OK. Default: 0 secrets. |
| R19 H5 Comunicación 48h | **H5F** | — | Plantilla sin PII. |
| R19 Ruleset Request (anexo) | — | **H1G..H5G** | Movido a doc GitHub dedicado (R20 §13). |

El documento canónico del plan por paso está en
`R19_ACCIONES_H1_H5_PASO_A_PASO.md`; R20 no lo invalida: lo complementa con
el split.

---

## Resumen ejecutivo

- **Firebase (H1F-H5F):** 5 pasos manuales en consola Firebase + GCP.
  Ninguno requiere credenciales nuevas; son changes de allowlist y
  una comunicación. H4F es condicional (0 secrets por default).
- **GitHub (H1G-H5G):** 1 PATCH idempotente al ruleset `Protect main`
  (id `17562241`). Agrega `modern-ci-aggregator` como check requerido
  preservando los 4 existentes.
- **Postponed por R20:** ruleset secundario `R19/*` (no justificado), copia
  de secrets prod → staging (fuera de scope), App Check enforce switch en
  los 3 CFs del canary (sigue `false`).

---

## Orden recomendado

1. **Antes del F4 cutover (S0-S14):**
   - H1F.1..H1F.3 (Auth domains).
   - H2F.1..H2F.6 (reCAPTCHA).
   - H3F.1..H3F.7 (Maps referrers).
2. **Durante preparación (ventana 48h antes de S15):**
   - H5F.1..H5F.4 (comunicación).
3. **Cuando G9 OK (post-staging functional smoke):**
   - H4F.1..H4F.4 (secrets, si aplica).
4. **Independiente, cualquier momento:**
   - H1G..H4G (PATCH ruleset). Efecto en el siguiente PR.
5. **Diferido:**
   - H5G — NO crear ruleset `R19/*`. Mantener 1 ruleset único.

---

## Checklist de evidencia

Para cada paso ejecutado, el ejecutor archiva:

- **H1F / H2F / H3F:** screenshot de la lista final (local, NO commit al repo).
- **H4F:** el CLI de Firebase CLI reporta que cada secret ID existe en
  staging (sin imprimir payload). El comando exacto vive en el runbook
  operativo fuera del repo.
- **H5F:** copia del mensaje enviado (local).
- **H1G..H3G:** salida de `gh api .../rulesets/17562241 | jq` pre y post
  PATCH.

Ninguna evidencia incluye PII, tokens ni referrers de producción.

---

## Qué NO cambia en R20 vs R19

- Ninguna rotación de credenciales productivas.
- Ningún permiso nuevo a terceros.
- Ningún cambio a CODEOWNERS.
- Ningún cambio a GitHub Pages (preserva histórico).
- Ningún `gh pr merge --admin` ni `SKIP_PREPUSH`.

---

## Referencias cruzadas

- `R19_ACCIONES_H1_H5_PASO_A_PASO.md` — plan consolidado R19.
- `R19_G9_STAGING_PROCEDURE.md` — procedimiento Fase 1-4 staging CF.
- `R19_RULESET_CHANGES_REQUEST.md` — pedido original (R20 lo vigoriza
  con el ID real y lo acota a H1G).
- `R20_ACCIONES_HUMANAS_H1_H5_FIREBASE.md` — detalle Firebase (este set).
- `R20_ACCIONES_HUMANAS_H1_H5_GITHUB.md` — detalle GitHub (este set).
