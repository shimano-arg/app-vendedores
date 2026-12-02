# R21 G9 — Preflight Deploy `getUsersDirectoryCF` a Staging

**Fecha:** 2026-12-02 · **Frente:** R21 §12 · **Base:** `origin/main@9d86543e`
**Estado:** PREFLIGHT PREPARADO — **NO EJECUTADO** (requiere OK explícito).

Este documento reemplaza el bloqueo `PF-4` reportado en R20 §G9 (`.firebaserc`
sin alias `staging` en `projects`) y endurece R19 `R19_G9_STAGING_PROCEDURE.md`
con verificaciones hechas en R21.

---

## Resumen del delta R20 → R21

| Bloqueo R20 | Verificado en R21 | Resultado |
|------------|-------------------|-----------|
| PF-4: alias `staging` ausente | `.firebaserc` ampliado en este PR | DESBLOQUEADO |
| Project staging existe | `firebase projects:list` muestra fila | VERIFICADO |
| Sites staging existen | `firebase hosting:sites:list --project staging` muestra 2 sites | VERIFICADO |
| Colisión site IDs prod/staging | distintos (`app-vendedores-shimano` vs `app-vendedores-staging` + `app-legacy-staging`) | SIN COLISIÓN |
| `getUsersDirectoryCF` secrets | no declara `secrets:` en `onCall` options | SIN SECRETS |
| `firebase use staging` | resuelve al project staging | OK |
| Dry-run `--only functions:getUsersDirectoryCF --project staging` | el CLI selecciona el project correcto; aborta por `functions/node_modules` ausente (entorno worktree) | ALIAS OK; deps pendientes |

---

## Pre-flight Checklist (10 items, R21 revisado)

- [ ] **PF-1** Firebase CLI `>= 15.27.0` (`firebase --version`). Verificado
      en worktree: **15.27.0** OK.
- [ ] **PF-2** Autenticado con rol `Cloud Functions Admin` en staging
      (`firebase login:list`).
- [ ] **PF-3** Proyecto `app-vendedores-staging` listado y accesible
      (`firebase projects:list`). **VERIFICADO R21** (project number
      `60275089405`, display `app-vendedores-staging`).
- [ ] **PF-4** `.firebaserc` contiene alias `projects.staging`. **RESUELTO
      EN ESTE PR.** `firebase use staging` → `Now using alias staging
      (app-vendedores-staging)`.
- [ ] **PF-5** Rama de deploy: `main` actualizado o rama de corte explícita
      post-merge de este PR. NO deploy desde una experimental.
- [ ] **PF-6** `functions/index.js` export `getUsersDirectoryCF` presente
      (líneas 1735-1804, verificado R21). Typecheck post-`npm --prefix
      functions ci`.
- [ ] **PF-7** Rate-limit staging definido: `1000 req/hr/uid` (más holgado
      que PROD = 600). Ver `RATE_LIMITS.getUsersDirectoryCF` en
      `functions/core/rate-limit-core.js`.
- [ ] **PF-8** Firestore staging con `/roles/{uid}` seedado con 3 fixtures
      (admin, gerente, vendedor) **sin PII real**.
- [ ] **PF-9** App Check desactivado en staging: la CF ya declara
      `enforceAppCheck: false` en código (línea 1739).
- [ ] **PF-10** Ventana coordinada y Mariano dio OK explícito en la tarea.

**Regla dura:** cualquier PF-x en `NO` → detenerse y pedir autorización.

---

## Dependencia de secrets — verificación R21

`functions/index.js:1735-1742` declara `getUsersDirectoryCF` sin lista
`secrets: [...]`. Comparando con otros callables que SÍ requieren SAP:

```text
grep "secrets:" functions/index.js  → 30+ callables con SAP_SL_PASSWORD
grep en el block getUsersDirectoryCF (1735-1804) → cero matches
```

**Conclusión:** H4F R20 estaba bien. **El deploy staging NO necesita copiar
ni crear `SAP_SL_PASSWORD` ni ningún otro secret.** Solo lectura Firestore
(`roles/{uid}`) vía Admin SDK con credenciales implícitas del runtime.

Si en una iteración futura se agrega lógica SAP a este callable, se deberá
crear un **nuevo** `SAP_SL_PASSWORD` separado en el project staging (NUNCA
reusar el valor productivo). Ver H4F.

---

## Procedimiento paso a paso

El procedimiento operacional vive en `R19_G9_STAGING_PROCEDURE.md` (Fases 1
a 4). R21 **no reemplaza** ese documento: solo levanta el bloqueo PF-4 y
agrega los datos verificados abajo.

### Fase 1 — Alta/verificación sites staging

El site `app-legacy-staging` **ya existe** (verificado R21). Si por
cualquier razón no estuviera disponible, ejecutar:

```bash
firebase hosting:sites:list --project staging
# Si falta app-legacy-staging:
firebase hosting:sites:create app-legacy-staging --project staging
```

### Fase 2 — Deploy CF

```bash
cd <repo-root>
npm --prefix functions ci     # instalar deps (requerido por CLI)
firebase deploy \
  --only functions:getUsersDirectoryCF \
  --project staging \
  --message "R21 G9 — alta CF staging getUsersDirectoryCF"
```

El flag `--project staging` ahora resuelve al project correcto por el alias
agregado en `.firebaserc`.

### Fase 3 — Smoke test

5 checks SC-1..SC-5 definidos en R19 §Fase 3. Sin variación.

### Fase 4 — Registro post-deploy

Agregar entrada a `R19_G9_STAGING_DEPLOY_LOG.md` con el SHA de `main`
post-merge y resultado SC-1..SC-5.

---

## Rollback si el deploy falla

```bash
firebase functions:delete getUsersDirectoryCF \
  --region southamerica-east1 \
  --project staging \
  --force
firebase functions:list --project staging | grep -i getUsersDirectoryCF
# Esperado: sin matches
```

PROD queda intacto. El deploy de prod es independiente (otro alias,
`default`).

---

## Autorización requerida ANTES de ejecutar

Este preflight documenta todo lo necesario para que un humano con rol
`Cloud Functions Admin` ejecute el deploy en una ventana coordinada.

**Claude Code NO ejecuta `firebase deploy` en esta tarea.** La autorización
para Mariano es:

> R21 G9 autoriza el deploy de `getUsersDirectoryCF` en staging con los
> parámetros de este documento. ¿Continuo con la Fase 2?

Hasta recibir ese OK, el estado del gate G9 es:

> **READY, NO EJECUTADO.**
