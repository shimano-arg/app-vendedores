# R17 F4 Runbook Ejecutable — Upgrade GitHub Pages → Firebase Hosting PROD

**Estatus:** R17 Frente F completado. R18 §15 valida este runbook operativo.

**Versión de referencia:** Firebase CLI 15.27.0+

---

## Checklist Validación CLI

Ejecutar ANTES de autorizar F4:

```bash
# 1. Verificar Firebase CLI disponible y versión correcta
firebase --version
# Esperado: 15.x.x (soporta firebase deploy --only hosting:target)

# 2. Listar proyectos Firebase disponibles
firebase projects:list | grep app-vendedores

# 3. Verificar autenticación y permisos (dry-run)
firebase deploy --dry-run --only hosting:app-legacy-staging \
  --project app-vendedores-staging
# Esperado: OK (sin apply)

# 4. Verificar que _site ya contiene output de build
ls -la _site/index.html
ls -la _site/sw.js
ls -la _site/stock.json
# Si no existen: correr node scripts/pages/build-pages-site.mjs _site PRIMERO
```

---

## Procedimiento F4 (Producción)

### Fase 1: Alta del sitio Firebase Hosting PROD

**Autorización requerida:** Mariano (vía email o canal autorizado per R10 §2)

```bash
# H1 — Crear sitio en PROD (ejecuta un autorizado en workstation segura)
firebase hosting:sites:create app-legacy-prod \
  --project app-vendedores-shimano
# Respuesta esperada:
#   Site "app-legacy-prod" created successfully
#   Web address: https://app-legacy-prod.web.app

# H2 — Verificar que se creó
firebase hosting:sites:list --project app-vendedores-shimano | grep app-legacy-prod

# H3 — Registrar el target en .firebaserc (CI hace esto después)
# Se actualiza automáticamente tras firebase deploy PROD, o manual:
firebase target:apply hosting app-legacy app-legacy-prod \
  --project app-vendedores-shimano
```

### Fase 2: Validación Pre-deploy

```bash
# H4 — Build reproducible (mismo proceso que GitHub Pages)
node scripts/pages/build-pages-site.mjs _site

# H5 — Verificar output
wc -l _site/index.html
# Esperado: > 100 líneas

file _site/stock.json
# Esperado: JSON file

ls -lh _site/app.bundle.js
# Esperado: > 1 MB

# H6 — Lint/health check opcional (si existe)
if [ -f scripts/validate-build.sh ]; then
  bash scripts/validate-build.sh _site
fi
```

### Fase 3: Deploy a PROD

**Punto de no retorno: posterior a esto, app-legacy-prod.web.app sirve público.**

```bash
# H7 — Deploy sólo hosting PROD (NUNCA genérico 'firebase deploy')
firebase deploy --only hosting:app-legacy \
  --project app-vendedores-shimano \
  --message "R17 F4 corte GitHub Pages → Firebase Hosting PROD"

# Esperado en logs:
#   ✔ Deploy complete! Dashboard URL: ...
#   Site URL: https://app-legacy-prod.web.app
```

### Fase 4: Validación Post-deploy

Ejecutar checks obligatorios (ETA ~3 min):

```bash
# H8 — Verificar HTTP 200 sobre index.html
curl -sI https://app-legacy-prod.web.app/ \
  | head -1
# Esperado: HTTP/2 200

# H9 — Verificar Cache-Control en sw.js
curl -sI https://app-legacy-prod.web.app/sw.js \
  | grep -i cache-control
# Esperado: cache-control: no-cache, no-store, must-revalidate

# H10 — Verificar JSON válido en stock.json
curl -s https://app-legacy-prod.web.app/stock.json \
  | jq . > /dev/null && echo "✓ JSON válido" || echo "✗ JSON inválido"

# H11 — Verificar tamaño de bundle
curl -sI https://app-legacy-prod.web.app/app.bundle.js \
  | grep -i content-length \
  | awk '{print "Bundle size:", $2, "bytes"}'
# Esperado: > 1000000 bytes

# H12 — Verificar disponibilidad de recursos clave
for file in index.html sw.js manifest.json styles/apple-design.css geo.json; do
  status=$(curl -sI "https://app-legacy-prod.web.app/$file" | head -1 | awk '{print $2}')
  echo "$file: HTTP $status"
done
# Esperado: todos HTTP 200

# H13 — Abrir navegador (sin login) y verificar UX básico
# Instrucción manual: abrir https://app-legacy-prod.web.app en incógnito
# Verificar:
#   - Pantalla de login carga
#   - No hay errores en console (F12 → Network/Console)
#   - Service worker está activo (Application → Service Workers)
```

---

## Procedimiento DNS (Opcional)

### Opción A: Sin dominio custom (paralelo GitHub Pages)

Comunicar al equipo que use: `https://app-legacy-prod.web.app`

GitHub Pages queda en `https://shimano-arg.github.io/app-vendedores/` (backup).

**Rollback:** retirar la URL de comunicación. Volver a usar GitHub Pages.

### Opción B: Con dominio custom (flip de DNS)

Prerequisito: poseer dominio y acceso a zona DNS (CloudFlare, Route 53, etc).

```bash
# H14 — Registrar dominio custom en Firebase Hosting PROD
# Pasos en Console Firebase:
#   1. Ir a Hosting → app-legacy-prod
#   2. Click "Add custom domain"
#   3. Ingresar dominio (ej: app.vendedores.shimano.com)
#   4. Firebase emite certificado TLS (automático)
#   5. Copiar los records DNS que Firebase indica
#   6. Agregar CNAME en zona DNS

# H15 — Esperar propagación DNS (puede tardar minutos a horas)
# Verificar con:
nslookup app.vendedores.shimano.com  # o dig en Linux
# Esperado: resuelve a app-legacy-prod.web.app

# H16 — Una vez DNS resuelto, hacer flip en la ventana acordada
# En CloudFlare/Route 53/etc:
#   - Cambiar CNAME a app-legacy-prod.web.app (o valor que Firebase indica)
#   - Bajar TTL a 60 segundos durante la ventana de cambio
#   - Después del flip OK, subirlo a 3600 segundos

# H17 — Verificar flip
curl -sI https://app.vendedores.shimano.com/ | head -1
# Esperado: HTTP/2 200 desde Firebase Hosting
```

**Rollback DNS:** revertir CNAME al value anterior (GitHub Pages CNAME o IP).

---

## Apagado GitHub Pages (Semana +7)

**Solo después de F4 estable ≥ 7 días en PROD sin regresiones:**

```bash
# H18 — Convertir deploy-pages.yml a workflow_dispatch
# En .github/workflows/deploy-pages.yml:
#   - Retirar trigger 'push'
#   - Dejar solo 'workflow_dispatch' manual
# Esto evita rebuilt automático pero permite reactivar en rollback

# H19 — Commit sin trigger automático
git add .github/workflows/deploy-pages.yml
git commit -m "F4: GitHub Pages a manual (backup para rollback)"
git push origin main

# H20 — Después semana +2 sin incidentes, eliminar workflow
# (si no hubo rollbacks)
```

---

## Rollback Completo (ETA < 15 min)

Escenario: F4 cortado hace horas, aparece regresión crítica.

```bash
# H21 — Revertir DNS (si hubo flip de dominio)
# En CloudFlare/Route 53/etc:
#   - Cambiar CNAME de vuelta al valor GitHub Pages original
#   - Esperar que TTL propague (~60 seg)
#   - Verificar con curl

# H22 — Reactivar GitHub Pages workflow
# En .github/workflows/deploy-pages.yml:
#   - Restaurar trigger 'push'
#   - Verifyonclick "Run workflow" en GitHub Actions
# O simplemente hacer push vacío a main:
git commit --allow-empty -m "F4 rollback: reactivar GitHub Pages" && git push origin main

# H23 — Verificar GitHub Pages responsivo
curl -sI https://shimano-arg.github.io/app-vendedores/ | head -1
# Esperado: HTTP 200

# H24 — Comunicar rollback al equipo
# Template: "F4 revertido por [razón]. Usá GitHub Pages nuevamente: https://shimano-arg.github.io/app-vendedores/"

# H25 — Documentar en ACCIONES_HUMANAS_PENDIENTES_CONSOLIDADAS.md
echo "2026-12-01 F4 rollback por [razón]. Usuario-X ejecutó H21-H24. Tiempo total: ~12 min." >> ACCIONES_HUMANAS_PENDIENTES_CONSOLIDADAS.md
```

---

## Verificación Sentry (Post-deploy)

Esperar 5-10 min tras deploy, luego:

```bash
# H26 — Chequear si hay errores nuevos relacionados a F4
# Ir a Sentry → app-vendedores project
# Filter: "edad: últimas 2 horas"
# Buscar: "app-legacy" o "Firebase Hosting"
# Esperado: 0 errores relacionados a F4

# Si hay spike: evaluar si es regresión real o ruido
# Si es real: ejecutar rollback (H21-H25)
```

---

## FinOps Impact (F4)

- Hosting PROD: Firebase Hosting free tier (< 10 GB/mes).
- DNS custom: sin costo si ya se posee dominio.
- No agrega Cloud Run, Cloud SQL ni infraestructura escalable.

**Presupuesto:** USD 0 (free tier).

---

## Anexo: Restauración de GitHub Pages Post-rollback

Si se hace rollback y luego se decide volver a intentar F4:

```bash
# Verificar que .github/workflows/deploy-pages.yml sigue existiendo
ls .github/workflows/deploy-pages.yml

# Si está en workflow_dispatch, hacer un run manual
# GitHub UI → Actions → Deploy Pages → "Run workflow"

# O simplemente un push
git commit --allow-empty -m "Re-build GitHub Pages" && git push origin main
```

---

## Checklist Final (R18 §15)

- [ ] Firebase CLI 15.27.0+ instalado y funcional.
- [ ] Sitio app-legacy-prod creado en PROD (H1-H3).
- [ ] Build local reproduce _site idéntico a GitHub Pages.
- [ ] Deploy PROD exitoso (H7).
- [ ] H8-H13 validaciones pasas (index.html, sw.js, stock.json, bundle, UX).
- [ ] Si DNS custom (H14-H17): resolución OK.
- [ ] Sentry sin errores nuevos (H26).
- [ ] Documento ACCIONES_HUMANAS_PENDIENTES_CONSOLIDADAS.md actualizado.

---

**Versión:** 1.0 (2026-12-01, R18 §15)
**Autor:** R18 Frente F automation
**Siguiente paso:** R18 §13 Gates G8+G9 validación, luego §18 Dockerfiles.
