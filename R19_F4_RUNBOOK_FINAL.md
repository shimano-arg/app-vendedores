# R19 F4 Runbook FINAL — GitHub Pages → Firebase Hosting PROD

**Versión:** 2.0 (refinada sobre R17 `R17_F4_RUNBOOK_EJECUTABLE.md`)
**Fecha:** 2026-12-01
**CLI verificado:** Firebase CLI **15.27.0** (`firebase --version`).
**Estado:** NO EJECUTADO — este documento describe 26 pasos; cada uno con
precondición, output esperado, comando copy-paste, rollback y tiempo.

**Restricciones:**
- NO retirar GitHub Pages (queda como backup).
- Solo hosting (NO functions, NO rules).
- Autorización explícita de Mariano ANTES de la Fase 3 (Deploy).

---

## Resumen Ejecutivo

| Fase | Pasos | Tiempo total | Punto de no retorno |
|------|-------|--------------|---------------------|
| 0. Pre-flight CLI | S0-S5 | ~5 min | NO |
| 1. Alta site PROD | S6-S9 | ~3 min | NO |
| 2. Build reproducible | S10-S13 | ~2 min | NO |
| 3. Deploy PROD | S14-S16 | ~3 min | **SÍ (S15)** |
| 4. Validación post-deploy | S17-S22 | ~5 min | NO |
| 5. DNS opcional | S23-S24 | ~60 min + propagación | SÍ si flip |
| 6. Apagado GH Pages diferido | S25-S26 | - | SÍ |

**Total estimado F4 (sin DNS):** ~18 min + 5 min buffer.
**Total estimado F4 (con DNS flip):** 90-180 min según TTL.

---

## Fase 0 — Pre-flight CLI (S0..S5)

### S0 — Verificar versión CLI

- **Precondición:** terminal con `firebase` en PATH.
- **Comando:**
  ```bash
  firebase --version
  ```
- **Output esperado:** `15.27.0` (o superior).
- **Tiempo:** 5 s.
- **Rollback:** N/A (solo lectura).
- **Punto de no retorno:** NO.

### S1 — Verificar autenticación

- **Precondición:** S0 OK.
- **Comando:**
  ```bash
  firebase login:list
  ```
- **Output esperado:** una cuenta listada con rol Owner o Hosting Admin en
  `app-vendedores-shimano`.
- **Tiempo:** 2 s.
- **Rollback:** N/A.
- **Punto de no retorno:** NO.

### S2 — Verificar proyectos accesibles

- **Precondición:** S1 OK.
- **Comando:**
  ```bash
  firebase projects:list | grep app-vendedores-shimano
  ```
- **Output esperado:** una línea con el project-id correcto.
- **Tiempo:** 3 s.
- **Rollback:** N/A.
- **Punto de no retorno:** NO.

### S3 — Dry-run deploy

- **Precondición:** S2 OK, `.firebaserc` contiene el alias.
- **Comando:**
  ```bash
  firebase deploy --dry-run --only hosting \
    --project app-vendedores-shimano
  ```
- **Output esperado:** `✔ Deploy complete! (dry-run)` sin cambios reales.
- **Tiempo:** 10 s.
- **Rollback:** N/A.
- **Punto de no retorno:** NO.

### S4 — Verificar `_site` existe o se puede generar

- **Precondición:** S3 OK.
- **Comando:**
  ```bash
  ls -la _site/index.html _site/sw.js _site/stock.json 2>/dev/null \
    || echo "FALTA — correr S10 primero"
  ```
- **Output esperado:** 3 archivos listados, o el fallback explícito.
- **Tiempo:** 2 s.
- **Rollback:** N/A.
- **Punto de no retorno:** NO.

### S5 — Confirmar autorización Mariano

- **Precondición:** S0..S4 OK.
- **Acción humana:** verificar que la tarea actual incluye
  "deploy F4 autorizado" o equivalente de Mariano (per feedback
  `feedback_deploy_autorizado_siempre.md`).
- **Comando:** N/A (comunicación manual).
- **Tiempo:** variable.
- **Rollback:** N/A.
- **Punto de no retorno:** NO.

---

## Fase 1 — Alta Site Firebase Hosting PROD (S6..S9)

### S6 — Listar sites existentes

- **Precondición:** Fase 0 completa.
- **Comando:**
  ```bash
  firebase hosting:sites:list --project app-vendedores-shimano
  ```
- **Output esperado:** listado JSON/tabular. Si ya existe
  `app-legacy-prod` → saltar a S10.
- **Tiempo:** 3 s.
- **Rollback:** N/A.
- **Punto de no retorno:** NO.

### S7 — Crear site si no existe

- **Precondición:** S6 confirmó ausencia.
- **Comando:**
  ```bash
  firebase hosting:sites:create app-legacy-prod \
    --project app-vendedores-shimano
  ```
- **Output esperado:**
  ```
  Site "app-legacy-prod" created successfully
  Web address: https://app-legacy-prod.web.app
  ```
- **Tiempo:** 15 s.
- **Rollback (S7-R):**
  ```bash
  firebase hosting:sites:delete app-legacy-prod \
    --project app-vendedores-shimano --force
  ```
- **Punto de no retorno:** NO (destructivo solo si se deployó).

### S8 — Verificar creación

- **Precondición:** S7 OK.
- **Comando:**
  ```bash
  firebase hosting:sites:list --project app-vendedores-shimano \
    | grep app-legacy-prod
  ```
- **Output esperado:** una línea con el site.
- **Tiempo:** 3 s.
- **Rollback:** N/A.
- **Punto de no retorno:** NO.

### S9 — Registrar target en `.firebaserc`

- **Precondición:** S8 OK.
- **Comando:**
  ```bash
  firebase target:apply hosting app-legacy app-legacy-prod \
    --project app-vendedores-shimano
  ```
- **Output esperado:** `.firebaserc` actualizado. Commitear en una rama
  separada (NO main directo).
- **Tiempo:** 10 s.
- **Rollback (S9-R):**
  ```bash
  firebase target:clear hosting app-legacy \
    --project app-vendedores-shimano
  ```
- **Punto de no retorno:** NO.

---

## Fase 2 — Build Reproducible (S10..S13)

### S10 — Ejecutar build

- **Precondición:** Fase 1 completa.
- **Comando:**
  ```bash
  node scripts/pages/build-pages-site.mjs _site
  ```
- **Output esperado:** `_site/` populado (index.html, sw.js, stock.json,
  app.bundle.js, geo.json, etc.).
- **Tiempo:** 90 s.
- **Rollback (S10-R):**
  ```bash
  rm -rf _site
  ```
- **Punto de no retorno:** NO.

### S11 — Verificar tamaño `index.html`

- **Precondición:** S10 OK.
- **Comando:**
  ```bash
  wc -l _site/index.html
  ```
- **Output esperado:** > 100 líneas. Típico: ~70 000 líneas.
- **Tiempo:** 2 s.
- **Rollback:** N/A.
- **Punto de no retorno:** NO.

### S12 — Verificar bundle JS

- **Precondición:** S11 OK.
- **Comando:**
  ```bash
  ls -lh _site/app.bundle.js
  ```
- **Output esperado:** tamaño > 1 MB. Típico: ~3 MB.
- **Tiempo:** 2 s.
- **Rollback:** N/A.
- **Punto de no retorno:** NO.

### S13 — Verificar `stock.json` es JSON válido

- **Precondición:** S12 OK.
- **Comando:**
  ```bash
  cat _site/stock.json | jq . > /dev/null && echo OK || echo INVALID
  ```
- **Output esperado:** `OK`.
- **Tiempo:** 2 s.
- **Rollback:** regenerar con S10.
- **Punto de no retorno:** NO.

---

## Fase 3 — Deploy a PROD (S14..S16)

### S14 — Confirmación explícita antes del punto de no retorno

- **Precondición:** Fase 2 completa + S5 OK.
- **Acción humana:** Mariano responde "procede" en el canal autorizado.
- **Comando:** N/A.
- **Tiempo:** variable.
- **Rollback:** N/A.
- **Punto de no retorno:** NO (último punto de aborto limpio).

### S15 — Deploy PROD (**PUNTO DE NO RETORNO**)

- **Precondición:** S14 OK.
- **Comando:**
  ```bash
  firebase deploy --only hosting:app-legacy \
    --project app-vendedores-shimano \
    --message "R19 F4 corte GitHub Pages -> Firebase Hosting PROD"
  ```
- **Output esperado:**
  ```
  ✔ Deploy complete!
  Project Console: https://console.firebase.google.com/project/app-vendedores-shimano/overview
  Hosting URL: https://app-legacy-prod.web.app
  ```
- **Tiempo:** 90 s.
- **Rollback (S15-R):**
  ```bash
  # Opción A: rollback a la versión previa en Firebase Console → Hosting → Historial
  # Opción B: re-deploy con _site de git previo
  git checkout <previous-sha> -- _site
  firebase deploy --only hosting:app-legacy --project app-vendedores-shimano
  # Opción C: deshabilitar site temporalmente
  firebase hosting:disable --site app-legacy-prod --force \
    --project app-vendedores-shimano
  ```
- **Punto de no retorno:** **SÍ**. Posterior a esto,
  `app-legacy-prod.web.app` sirve público.

### S16 — Revisar logs del deploy

- **Precondición:** S15 OK.
- **Comando:**
  ```bash
  firebase hosting:channel:list --site app-legacy-prod \
    --project app-vendedores-shimano
  ```
- **Output esperado:** channel `live` con versión reciente.
- **Tiempo:** 5 s.
- **Rollback:** S15-R.
- **Punto de no retorno:** NO.

---

## Fase 4 — Validación Post-deploy (S17..S22)

### S17 — HTTP 200 en index

- **Precondición:** Fase 3 completa.
- **Comando:**
  ```bash
  curl -sI https://app-legacy-prod.web.app/ | head -1
  ```
- **Output esperado:** `HTTP/2 200`.
- **Tiempo:** 3 s.
- **Rollback:** S15-R.
- **Punto de no retorno:** NO.

### S18 — Cache-Control correcto en `sw.js`

- **Precondición:** S17 OK.
- **Comando:**
  ```bash
  curl -sI https://app-legacy-prod.web.app/sw.js | grep -i cache-control
  ```
- **Output esperado:** `cache-control: no-cache, no-store, must-revalidate`
  (service worker nunca cacheado — crítico PWA).
- **Tiempo:** 3 s.
- **Rollback:** revisar `firebase.json` headers; redeploy con fix.
- **Punto de no retorno:** NO.

### S19 — JSON de `stock.json` válido

- **Precondición:** S18 OK.
- **Comando:**
  ```bash
  curl -s https://app-legacy-prod.web.app/stock.json | jq . > /dev/null \
    && echo OK || echo INVALID
  ```
- **Output esperado:** `OK`.
- **Tiempo:** 3 s.
- **Rollback:** S15-R.
- **Punto de no retorno:** NO.

### S20 — Tamaño de bundle razonable

- **Precondición:** S19 OK.
- **Comando:**
  ```bash
  curl -sI https://app-legacy-prod.web.app/app.bundle.js \
    | grep -i content-length
  ```
- **Output esperado:** `content-length: > 1000000`.
- **Tiempo:** 3 s.
- **Rollback:** N/A.
- **Punto de no retorno:** NO.

### S21 — Recursos auxiliares HTTP 200

- **Precondición:** S20 OK.
- **Comando:**
  ```bash
  for f in index.html sw.js manifest.json styles/apple-design.css geo.json; do
    s=$(curl -sI "https://app-legacy-prod.web.app/$f" | head -1 | awk '{print $2}')
    echo "$f: HTTP $s"
  done
  ```
- **Output esperado:** todos `200`.
- **Tiempo:** 10 s.
- **Rollback:** S15-R si falla alguno crítico.
- **Punto de no retorno:** NO.

### S22 — Smoke UX manual

- **Precondición:** S21 OK.
- **Acción humana:** abrir `https://app-legacy-prod.web.app` en modo
  incógnito.
  - Validar: pantalla de login carga, no hay errores en Console (F12 →
    Console), service worker activo (Application → Service Workers).
- **Comando:** N/A.
- **Tiempo:** 2 min.
- **Rollback:** S15-R si hay regresión UX.
- **Punto de no retorno:** NO.

---

## Fase 5 — DNS Custom (Opcional) — S23..S24

### S23 — Agregar dominio custom en Firebase Console

- **Precondición:** Fase 4 estable 48h.
- **Acción humana:**
  1. Firebase Console → Hosting → `app-legacy-prod`.
  2. "Add custom domain".
  3. Ingresar FQDN (ej `app.vendedores.<zona>.com`).
  4. Firebase emite certificado TLS automático.
  5. Copiar records CNAME a la zona DNS.
- **Comando:** N/A (UI).
- **Tiempo:** 10 min.
- **Rollback (S23-R):** remover dominio custom desde el mismo UI.
- **Punto de no retorno:** NO.

### S24 — Flip DNS CNAME

- **Precondición:** S23 OK + TLS emitido + ventana de cambio comunicada.
- **Acción humana:** en CloudFlare/Route 53/etc:
  1. Bajar TTL a 60 s una hora antes.
  2. Cambiar CNAME al valor Firebase.
  3. Esperar propagación (`nslookup` o `dig`).
  4. Subir TTL de nuevo a 3600 s una vez estable.
- **Comando (verificación):**
  ```bash
  curl -sI https://<dominio-custom>/ | head -1
  ```
- **Output esperado:** `HTTP/2 200` desde Firebase.
- **Tiempo:** 60-180 min según TTL.
- **Rollback (S24-R):** revertir CNAME al valor previo (GitHub Pages).
- **Punto de no retorno:** **SÍ** (DNS afecta todos los clientes).

---

## Fase 6 — Apagado GitHub Pages Diferido (S25..S26)

### S25 — Convertir workflow a `workflow_dispatch`

- **Precondición:** F4 estable ≥ 7 días sin incidentes.
- **Acción:** editar `.github/workflows/deploy-pages.yml`:
  - Remover trigger `push`.
  - Dejar solo `workflow_dispatch`.
- **Comando:**
  ```bash
  git add .github/workflows/deploy-pages.yml
  git commit -m "F4: GitHub Pages manual (backup rollback)"
  git push origin main
  ```
- **Tiempo:** 5 min.
- **Rollback:** re-agregar trigger `push`.
- **Punto de no retorno:** NO.

### S26 — Eliminar workflow (semana +14)

- **Precondición:** S25 + 14 días sin rollbacks.
- **Comando:**
  ```bash
  git rm .github/workflows/deploy-pages.yml
  git commit -m "F4: retirar GitHub Pages workflow"
  git push origin main
  ```
- **Tiempo:** 5 min.
- **Rollback (S26-R):**
  ```bash
  git revert HEAD
  git push origin main
  ```
- **Punto de no retorno:** **SÍ** (hay que recrear el workflow desde cero
  si se requiere rollback más allá del historial corto).

---

## Rollback Global F4 (Escenario Catastrófico)

**ETA:** 10-15 min.

1. **S15-R** (deshabilitar site Firebase).
2. **S24-R** si hubo flip DNS: revertir CNAME.
3. Reactivar GitHub Pages:
   ```bash
   git commit --allow-empty -m "F4 rollback: GitHub Pages activo"
   git push origin main
   ```
4. Verificar `curl -sI https://<gh-pages-url>/` → HTTP 200.
5. Comunicar al equipo (plantilla en §H5 de `R19_ACCIONES_H1_H5_PASO_A_PASO.md`).
6. Documentar incidente.

---

## FinOps F4

- Firebase Hosting free tier: 10 GB/mes storage + 360 MB/día egress.
- App legacy: < 5 MB total assets, egress estimado < 1 GB/mes.
- **Presupuesto F4:** USD 0 (free tier).
- GitHub Pages seguirá activo como backup hasta S26 → USD 0.

---

## Checklist Final F4

- [ ] Fase 0 — Pre-flight CLI (S0..S5)
- [ ] Fase 1 — Alta site PROD (S6..S9)
- [ ] Fase 2 — Build reproducible (S10..S13)
- [ ] Fase 3 — Deploy PROD (S14..S16) — **autorización explícita Mariano**
- [ ] Fase 4 — Validación post-deploy (S17..S22)
- [ ] Fase 5 — DNS custom (S23..S24) — opcional, ventana coordinada
- [ ] Fase 6 — Apagado GH Pages (S25..S26) — diferido 7-14 días

---

**Versión:** 2.0 (R19 §12)
**Autor:** R19 Frente E
**Supersedes:** R17_F4_RUNBOOK_EJECUTABLE.md (26 pasos agrupados; cada
paso ahora con precondición, output, tiempo, rollback y marca de punto de
no retorno).
