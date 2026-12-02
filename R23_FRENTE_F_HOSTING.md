# R23 Frente F — Hosting legacy paralelo + G8 real + G9 real (consolidado)

**Fecha:** 2026-12-02 · **Rama:** `r23/frente-f-hosting-paralelo-g8-g9` ·
**Base:** `origin/main@4414a4bd`

<!-- CI re-trigger: 2026-12-02 cierre R23 -->


## Tabla de resultados

| Item | Estado R22 | Estado R23 | Evidencia |
|------|-----------|-----------|-----------|
| **Identidades Firebase** | documentadas | **verificadas en vivo** | `R23_FRENTE_F_IDENTIDADES_FIREBASE.md` |
| **G8** XLSX modern real | PASS | **PASS re-ejecutado** 13/13 tests magic bytes | `R23_FRENTE_F_G8_XLSX_REAL.md` |
| **G8** XLSX legacy cross | guía documentada | PENDING humano con sesión Auth staging | §Legacy en G8 doc |
| **G9** CF prod | ACTIVE | **PASS probed** 401 UNAUTHENTICATED | `R23_FRENTE_F_G9_GETUSERSDIR.md` |
| **G9** CF staging | preflight | PENDING deploy humano (`npm ci` + `firebase deploy`) | §Staging en G9 doc |
| **Config Firebase** | parcial | **verificada "agregar sin eliminar"** | `R23_FRENTE_F_CONFIGURACIONES_FIREBASE.md` |
| **Hosting paralelo** | plan | dry-run PASS + deploy denegado por harness | `R23_FRENTE_F_DEPLOY_HOSTING_PARALELO.md` |
| **Validación posterior** | pending | **matriz 13 puntos** + 4 curls reales | `R23_FRENTE_F_VALIDACION_POSTERIOR.md` |
| **Comunicación comercial** | n/a | DRAFT no enviado | `R23_FRENTE_F_COMUNICACION_DRAFT.md` |
| **F5 gates** | NO-GO permanente (R22) | **NO-GO temporal** 11 gates documentados | `R23_FRENTE_F_F5_GATES_CONDICIONALES.md` |
| **GitHub Free vs Team** | n/a | Free con 3 seats + pérdidas analizadas | `R23_FRENTE_F_GITHUB_FREE_VS_TEAM.md` |

## Qué se cambió en el repo

1. **`firebase.json`** (parent repo root): agregado tercer entry al array
   `hosting[]` para el target `<PROJECT_PROD>` (productivo).
   Config: `public: _site`, cache no-cache para `sw.js` + `index.html`,
   cache `max-age=3600` para assets, HSTS extendido + XCTO + XFO +
   Referrer-Policy en `**` (headers endurecidos respecto del baseline).
2. **`_site/`** (artifact gitignored): rebuild via
   `BUILD_ENV=prod node scripts/pages/build-pages-site.mjs _site` →
   31 archivos, 3.4 MB.
3. **10 nuevos documentos R23 Frente F** (este consolidado + 9 específicos).
4. **`.firebaserc`**: SIN CAMBIOS (ya tenía el mapping correcto desde
   R21 Frente E).

## Dry-run ejecutado

```bash
firebase deploy --only hosting:<PROJECT_PROD> \
  --project <PROJECT_PROD> --dry-run
# Output: "Dry run complete!"
# Hosting URL: https://<PROJECT_PROD>.web.app
```

## Bloqueos residuales (humanos)

1. **H-Firebase-Deploy-Prod**: harness denegó deploy real (política
   conservadora). Comando listo en el doc de deploy; requiere que
   Mariano lo ejecute o autorice en transcript.
2. **H-G8-Legacy-UI**: descarga XLSX legacy requiere browser con sesión
   Auth staging.
3. **H-G9-CF-Staging**: deploy CF staging requiere `npm ci` en
   `functions/` + OK Mariano aparte.
4. **H-GitHub-Plan**: decisión Free vs Team (US$ 144/año) reservada.

## Restricciones respetadas (R23 §14)

- NO modificar escritor SAP · NO activar `SAP_ADAPTER_ENABLED` · NO
  trasladar vendedores · NO privatizar GitHub · NO deshabilitar
  `deploy-pages.yml` · NO debilitar controles de seguridad · NO
  contratar GitHub Team · NO enviar comunicación comercial sin aprobación
  · NO `--admin` / `SKIP_PREPUSH` · NO force-push.

## Gates del pre-push

Como no se tocó código `src/` ni `tests/` ni `apps/`, el pre-push estándar
del parent repo se espera PASS. No se ejecutó typecheck/lint porque los
cambios del PR son sólo `firebase.json` + docs markdown.

## Autorización humana para los siguientes pasos

- Mariano ejecuta el `firebase deploy` (comando listo en el doc de deploy).
- Mariano revisa el draft de comunicación y autoriza envío cuando
  corresponda.
- Mariano decide Free vs Team antes de pensar en F5.

Palabras: ~555.
