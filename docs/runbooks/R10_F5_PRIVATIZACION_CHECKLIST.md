# Runbook R10 F5 — Privatización del repositorio (checklist)

**Scope:** fase final de la modernización. Pasa el repositorio de público a
privado una vez que el hosting ya no depende de la visibilidad pública y
los flujos de CI/CD están preparados. Este runbook es **solamente un
checklist verificable**: no ejecuta la privatización.

**Pre-requisito:** F4 (corte productivo, ver `R10_F4_CORTE_PRODUCTIVO.md`)
en estado `SHIPPED` por ≥ 7 días.

**Prohibido mientras F5 no sea autorizado:**

- Cambiar visibilidad del repo.
- Borrar `.github/workflows/deploy-pages.yml` (hasta F4 + 7 días).
- Mover rulesets o branch protection antes de validarlos en el fork
  privado de prueba.

---

## 1. Dependencias de visibilidad pública (a resolver antes de F5)

| # | Dependencia | Estado objetivo | Evidencia |
|---|-------------|-----------------|-----------|
| 1 | `deploy-pages.yml` publica a GitHub Pages desde repo público | Reemplazado por Firebase Hosting (F4 SHIPPED) | §9 R10_F4 |
| 2 | Links a archivos crudos del repo en docs públicas | Migrados a un canal privado | Buscar `raw.githubusercontent.com/shimano-arg/app-vendedores` |
| 3 | PRs abiertos con dependencia de forks públicos | Migrados / cerrados | `gh pr list --state open --json isDraft,headRepositoryOwner` |
| 4 | Workflows con `permissions: pages: write` | Removidos o archivados | Grep `pages: write` en `.github/workflows` |
| 5 | Secret scanning + push protection habilitados | ON en settings → Security | Capture de Settings |
| 6 | Credenciales históricamente pusheadas | Rotadas | Checklist AI_08 + security audit |

Cada dependencia debe quedar listada como RESUELTA o ACEPTADA en la bitácora.

---

## 2. Pre-requisitos de plan GitHub

Para que las reglas de protección y los workflows sigan funcionando sin
cambiar el consumo de minutos:

- [ ] La organización `shimano-arg` tiene plan GitHub Team / Enterprise
      (los repos privados requieren plan para rulesets avanzados y para
      `required_status_checks` sobre merge queue).
- [ ] Minutos de GitHub Actions disponibles para el mes >= gasto histórico
      del repo público × 1.5 (los runners privados consumen minutos
      facturables; el público es gratuito). Revisar **antes** de privatizar.
- [ ] Plan de Advanced Security o equivalente si se depende de Code Scanning
      sobre repo privado.

Si alguno falla, **parar F5** hasta confirmar presupuesto con Mariano.
Costos no autorizados por R10 §5 están prohibidos.

---

## 3. Rulesets y branch protection

Los rulesets que hoy existen en el repo público deben recrearse en el
privado. Procedimiento recomendado:

```bash
# Snapshot pre-privatización (ya existente en runbooks):
gh api "repos/<ORG>/<REPO>/rulesets" > rulesets_snapshot_pre_privacy.json
```

Checklist:

- [ ] Snapshot creado y guardado fuera del repo (Desktop o canal privado).
- [ ] Ruleset `main`: `required_pull_request_reviews` ≥ 1, `required_status_checks`
      incluye `biome`, `typecheck`, `tests:unit`, `rules-emulator`.
- [ ] Bypass actors: lista mínima verificada; nada de `admin bypass` abierto.
- [ ] Conditions: `include: refs/heads/main`, `exclude: []`.
- [ ] Se ejecutó un push de prueba a una rama feature verificando que el
      ruleset dispara check en el repo privado.

---

## 4. Hosting independiente post-privatización

Cuando el repo pase a privado, los workflows que empujan a Firebase deben
usar credenciales efímeras OIDC, no tokens de larga vida:

- [ ] Workflow de deploy a Firebase usa `google-github-actions/auth@v2`
      con Workload Identity Federation (no un service account JSON).
- [ ] El pool de identidad en Google Cloud está provisionado y mapea
      `repo:<ORG>/<REPO>:ref:refs/heads/main`.
- [ ] Service account de deploy tiene sólo `firebasehosting.admin` sobre
      el proyecto de hosting (prod o staging) — ningún permiso extra.
- [ ] Tokens antiguos revocados (ver A07/A08 para el flujo).

---

## 5. Minutos GHA — baseline y techo

Los runners Actions son gratis en público y pagos en privado. Para evitar
una sorpresa en la primera facturación posterior a F5:

- [ ] Medir uso del mes previo (`gh api
      /repos/<ORG>/<REPO>/actions/usage`) y dejar la cifra en bitácora.
- [ ] Definir un techo mensual acordado con Mariano (p. ej. 50 000 minutos).
- [ ] Workflows cron > 1 run/día revisados: deshabilitar los redundantes.
- [ ] El job `send-milestone-report` continúa `workflow_dispatch` (cero
      runs automáticos).
- [ ] Workflows de smoke que corren en cada push a `main` revisados
      (el bump de frecuencia post-privatización no debe duplicar costo).

---

## 6. Costos asociados estimados

(todas las cifras son estimaciones; consultar la cuenta real antes de F5)

| Rubro | Antes (público) | Después (privado) | Delta |
|-------|-----------------|-------------------|-------|
| Minutos Actions | 0 (gratis) | ~ facturado | A medir en §5 |
| Firebase Hosting | 0 (free tier) | 0 (free tier) | 0 |
| Secret scanning | 0 (público) | 0 si Team, paid si Advanced Security | depende de plan |
| Dependabot alerts | 0 | 0 | 0 |

Si F5 implica subir de plan la organización, **se requiere autorización
explícita de Mariano** antes de activar la privatización.

---

## 7. Backups / exports

Antes de volver privado:

- [ ] `git clone --mirror` del repo guardado fuera del server (NO en
      Google Drive compartido público).
- [ ] Backup de Issues y PRs vía `gh` o el export nativo de GitHub.
- [ ] Backup de Rulesets JSON (§3).
- [ ] Backup de settings (hooks, pages config, webhooks) impreso a doc
      privado.

---

## 8. Procedimiento de privatización

Cuando los §1 a §7 estén OK:

1. Comunicar al equipo (ventana de ~1 h en la que el repo deja de ser
   accesible desde URLs públicas).
2. Verificar con el checklist §3 y §4 que todo responde.
3. Settings → General → Danger Zone → Change visibility → Private.
4. Confirmar que `shimano-arg.github.io/app-vendedores/` deja de servir
   (si GH Pages seguía activo). Si F4 ya cortó, este paso es N/A.
5. Reaplicar rulesets desde el snapshot §3 si GitHub no los preservó.
6. Verificar con un push de prueba que CI sigue corriendo.
7. Confirmar visibilidad: `gh repo view <ORG>/<REPO> --json visibility`
   debe devolver `"visibility":"private"`.

---

## 9. Rollback

- Settings → Change visibility → Public.
- Ruleset: reaplicar snapshot público.
- Pages: re-activar workflow si F4 todavía no cerró.

---

## 10. Post-privatización

- [ ] Monitoreo semanal de minutos Actions durante el primer mes.
- [ ] Revisión trimestral de los rulesets (drift).
- [ ] Documentación pública (README, portal del equipo) actualizada para
      que ya no linkee a URLs crudas del repo.
- [ ] Bitácora cerrada con la fecha efectiva de F5 SHIPPED.
