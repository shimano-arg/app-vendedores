# R23 Frente F — F5 Gates condicionales (NO-GO temporal)

**Fecha:** 2026-12-02 · **Scope:** R23 §17 — corrige la interpretación R22
que trataba F5 como NO-GO permanente.

## Decisión R23

**F5 NO-GO TEMPORAL — NO permanente.**

R23 §17 rectifica: F5 (privatización del repo GitHub + corte definitivo
del canal público) queda en espera **hasta que se cumplan los gates
listados abajo + autorización humana expresa de Mariano**. No se descarta;
simplemente no se ejecuta en R23 ni se anticipa calendario.

## Checklist de gates para habilitar F5

Debe cumplirse **toda** la lista antes de pedir autorización final.

### Gate 1 — F4 operativo (cutover ejecutado)

- [ ] F4 ejecutado completo (26 pasos del runbook `R19_F4_RUNBOOK_FINAL.md`).
- [ ] F4-S15 (`firebase deploy --only hosting --project default`) exitoso.
- [ ] Zero regressions reportadas en los 72h posteriores a F4.

**Estado R23:** F4 **preparado** (R21+R22+R23), no ejecutado. Gate abierto.

### Gate 2 — URL nueva comercialmente adoptada

- [ ] Comunicación comercial enviada (ver `R23_FRENTE_F_COMUNICACION_DRAFT.md`).
- [ ] Vendedores reportan uso efectivo de la nueva URL (no "preferencia
      por GH Pages").
- [ ] Mediciones de tráfico Firebase Hosting > 50% del uso total en una
      semana completa.

**Estado R23:** nueva URL **sin deploy real** (dry-run PASS, deploy
humano pendiente). Gate abierto.

### Gate 3 — ≥7 días de observación tras transición efectiva F4

- [ ] 7 días calendario (NO desde publicación paralela; desde **uso
      comercial real** post F4-S15).
- [ ] Logs Firebase + Cloud Functions sin spikes de 5xx / error rate.
- [ ] Sin tickets de "no puedo loguear" / "no carga".

**Estado R23:** contador NO empezado — F4 no ejecutado. Gate abierto.

### Gate 4 — Consumidores externos identificados

- [ ] Inventario de consumidores del repo público (no sólo vendedores):
      BI externo, agencias, integraciones de terceros.
- [ ] Cada consumidor contactado y re-dirigido a la URL nueva (si
      aplica) o informado de la privatización.
- [ ] NO romper integración SETUP logística (`reference_setup_api_integracion`),
      MELI-SHIMANO (`project_meli_shimano`), ni workflows n8n.

**Estado R23:** inventario **no hecho** en este PR. Gate abierto. Acción
humana asignable: Mariano + Pablo + Claudio (BI) mapean dependencias.

### Gate 5 — GitHub Pages ya no indispensable

- [ ] Ningún vendedor usa `shimano-arg.github.io/app-vendedores` como
      "link favorito" en reuniones con clientes.
- [ ] Ningún PDF público (catálogo, pitch, propuesta) referencia la URL
      de GH Pages.
- [ ] El bot WhatsApp no linkea a GH Pages (verificar
      `project_shimano_whatsapp_agent`).

**Estado R23:** Pending auditoría.

### Gate 6 — Seguridad revisada

- [ ] Branch protection + required checks en la rama `main` preservados
      post-privatización (R21 Frente C ruleset).
- [ ] CodeQL / Dependabot alerts: los alertas vigentes no cambian
      visibilidad al pasar a privado.
- [ ] Secret scanning habilitado y sin hallazgos nuevos.
- [ ] Pre-push / pre-commit hooks funcionan en repo privado.
- [ ] Los contribuidores externos (si los hay) tienen acceso de "Read
      only" o están retirados.

**Estado R23:** R22 Frente D (CI integral) + R23 Frente D (seguridad
GitHub CI) sentaron la base. Gate requiere re-verificación post-F4.

### Gate 7 — Workflows compatibles con repo privado

- [ ] `deploy-pages.yml` deshabilitado o retirado (no tiene sentido en
      repo privado con GH Pages apagado).
- [ ] `anti-admin-merge-detector.yml` sigue funcionando.
- [ ] `modern-ci-aggregator.yml` + todos los de `/.github/workflows`
      pasan check de "works on private repo".
- [ ] GitHub Actions minutes cuota: suficiente en el plan vigente.

**Estado R23:** Pending.

### Gate 8 — Protecciones de rama preservadas

- [ ] Rama `main` protegida (required status checks + required review +
      no force push).
- [ ] Rama `dev` protegida (feedback `feedback_app_vendedores_dev_branch`).
- [ ] CODEOWNERS funciona en repo privado.

**Estado R23:** R21/R22/R23 Frente D aplicaron ruleset. Gate requiere
reconfirmación post-F5.

### Gate 9 — Accesos verificados

- [ ] Lista completa de usuarios del repo `shimano-arg/app-vendedores`
      revisada.
- [ ] Usuarios con role "Admin" / "Maintain" auditados (debería ser
      solo Mariano y 1-2 más).
- [ ] Usuarios con role "Write" / "Triage" revisados (incluye Claude
      Code bots).
- [ ] Deploy keys / fine-grained PATs: inventario y rotación si
      corresponde.

**Estado R23:** Pending — acción humana con acceso GitHub Enterprise.

### Gate 10 — Plan GitHub adecuado

- [ ] Verificar que `shimano-arg` tiene Plan Team o superior (ver
      `R23_FRENTE_F_GITHUB_FREE_VS_TEAM.md`).
- [ ] Si Plan Free y Rulesets / Required checks no soportan repos
      privados → **no privatizar**.
- [ ] Costo Team / Enterprise aprobado por Mariano.

**Estado R23:** analizado en documento específico.

### Gate 11 — Autorización humana expresa

- [ ] Mariano aprueba por escrito el pase a privado.
- [ ] Aprobación incluye fecha estimada, responsable del
      rollback si hay regresión, y plan para mantener BI externo
      funcionando.

**Estado R23:** NO solicitada aún.

## Qué NO cuenta como "autorización"

- Un "OK" verbal en reunión sin registro escrito.
- Autorización implícita por "el runbook lo pide".
- Autorización escrita a Claude Code sin la frase "autorizo el pase a
  privado".
- Autorización de R23 §16 (solo autoriza hosting paralelo, no privatizar).

## Preparación R23 (no ejecutar)

- [x] Documentos borrador listos.
- [x] Hosting paralelo preparado + dry-run PASS.
- [x] Checklist de gates documentado (este archivo).
- [ ] Deploy hosting paralelo (humano).
- [ ] 7 días de observación (post F4).
- [ ] Ejecución F5 (una vez cumplidos los 11 gates + autorización).

## Riesgos si se saltan gates

| Gate saltado | Riesgo |
|-------------|--------|
| 1 (F4 no operativo) | Vendedores sin backup si falla la nueva URL |
| 3 (<7 días) | Regresiones ocultas no detectadas pasan a privado → difícil diagnóstico |
| 4 (consumidores externos) | Rompemos BI / integración sin aviso |
| 6 (seguridad) | Repo privado con PATs expuestos = peor que público |
| 10 (plan GitHub) | Pasa a privado + pierde Rulesets → fail-open |
| 11 (autorización) | Acción no autorizada → reversión inmediata + pérdida de confianza |

## Reversibilidad

**Privatizar NO es irreversible** (GitHub permite volver a público) PERO:

- URLs del repo público quedan rotas (404 permanente mientras privado).
- `shimano-arg.github.io/app-vendedores` deja de responder si no se
  publica por otro canal.
- Integraciones basadas en "git clone del repo público" fallan.

Por esto Mariano reservó la decisión y R23 mantiene NO-GO temporal.
