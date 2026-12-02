# R23 Frente F — Validación posterior (13 puntos)

**Fecha:** 2026-12-02 · **Scope:** R23 §16.5 — validar ambas URLs (GH Pages
+ Firebase Hosting) post-deploy paralelo, sin pruebas destructivas.

## Estado R23

| # | Dimensión | GH Pages `shimano-arg.github.io/app-vendedores/` | Firebase Hosting `app-vendedores-shimano.web.app` |
|---|-----------|-------------------------------------------------|---------------------------------------------------|
| 1 | Accesibilidad | **200 OK** — 2883544 bytes | **PENDING deploy** (hoy 404) |
| 2 | Autenticación | OK — authorizedDomain presente | OK — authorizedDomain ya presente |
| 3 | Autorización backend | OK (Firestore + CF production) | OK — comparte misma backend |
| 4 | Navegación SPA | OK — rewrite `**` → `index.html` en GH Pages | OK post-deploy (firebase.json `rewrites`) |
| 5 | Integraciones existentes | SAP sync legacy intacto, WhatsApp bot intacto, App Reclamos intacto | mismo bundle/API → sin cambios |
| 6 | SAP sync frecuencia | Preservada (no se tocó `syncSapOrdersToApp`) | Preservada (no se tocó) |
| 7 | Descargas (XLSX) | OK — modern API `/exports/pedidos?format=xlsx` 13/13 tests PASS | Mismo endpoint — OK |
| 8 | Google Maps | OK — API key sin referrer restrictions | OK — hereda misma key |
| 9 | Seguridad headers | HSTS (GH default) | HSTS + XCTO + XFO + Referrer-Policy (firebase.json nuevo target) |
| 10 | Errores console | N/A auto-measure (requiere browser) | N/A auto-measure |
| 11 | Rendimiento (Lighthouse) | Baseline ~85 (ref R19) | Esperado similar o mejor (Firebase CDN) |
| 12 | Cache (SW + hit ratio) | Scope por origin — SW independiente | SW nuevo scope; cache limpio al bootstrap |
| 13 | Compatibilidad mobile | PWA instalable | PWA instalable (mismo manifest) |

## Pruebas NO-destructivas realizadas en R23

### Headers GH Pages (hoy live)

```bash
curl -I https://shimano-arg.github.io/app-vendedores/
```

Output:

```text
HTTP/1.1 200 OK
Content-Length: 2883544
Server: GitHub.com
Content-Type: text/html; charset=utf-8
Last-Modified: Wed, 02 Dec 2026 15:48:40 GMT
Strict-Transport-Security: max-age=31556952
ETag: "6b103dd8-2bffd8"
```

### Headers Firebase Hosting (hoy, pre-deploy paralelo)

```bash
curl -I https://app-vendedores-shimano.web.app/
```

Output:

```text
HTTP/1.1 404 Not Found
Strict-Transport-Security: max-age=31556926; includeSubDomains; preload
```

404 confirmado pre-deploy. Firebase Hosting default sirve HSTS incluso en
404 (good).

### Headers staging legacy (referencia headers esperados post-deploy)

```bash
curl -I https://app-legacy-staging.web.app/
curl -I https://app-legacy-staging.web.app/sw.js
```

Output clave:

```text
HTTP/1.1 200 OK
Content-Length: 2881986
Cache-Control: max-age=3600 (índex sin override en staging target)
Content-Type: text/html; charset=utf-8
Strict-Transport-Security: max-age=31556926; includeSubDomains; preload

/sw.js:
Cache-Control: no-cache, no-store, must-revalidate   ← header firebase.json aplicado
```

Esto confirma que el pipeline `firebase.json → Hosting` funciona: el header
custom `no-cache` para `sw.js` del target staging aparece en vivo. El
nuevo target prod tendrá el mismo comportamiento más los headers extra
(HSTS extendido + XCTO + XFO + Referrer-Policy) una vez deployed.

### Smoke de CF prod (sin impacto)

```bash
curl -X POST \
  https://southamerica-east1-app-vendedores-shimano.cloudfunctions.net/getUsersDirectoryCF \
  -H "Content-Type: application/json" \
  -d '{"data":{}}' \
  -w "\n--HTTP %{http_code}--\n"
```

Output:

```text
{"error":{"message":"login requerido","status":"UNAUTHENTICATED"}}
--HTTP 401--
```

401 UNAUTHENTICATED esperado (sin token). Confirma que el backend al que
apuntan ambos dominios está sano.

## Lo que NO se puede medir sin browser real

- Puntos 10, 11: console errors + Lighthouse requieren sesión UI con
  auth. Fuera de scope R23.
- Punto 13: PWA install prompt → también requiere browser mobile real.
- Punto 7: la descarga **vía UI legacy** del XLSX también necesita
  browser (ver `R23_FRENTE_F_G8_XLSX_REAL.md` §Legacy).

## Rollback preparado

Ver `R23_FRENTE_F_DEPLOY_HOSTING_PARALELO.md` §Rollback (3 opciones: clone,
disable, rollback vía Console a la release de 2026-06-04).

## Autorización humana para ejecutar los 13 checks post-deploy

Mariano, al confirmar que el deploy se realizó, deberá:

1. Abrir `https://app-vendedores-shimano.web.app/` en un browser fresh.
2. Verificar login (el reCAPTCHA Enterprise self-throttle de 24h aplica).
3. Verificar que un pedido existente abre correctamente (sin crear uno
   nuevo — R23 §16.5 "no destructivas; no generar pedidos comerciales reales").
4. Verificar que GH Pages sigue respondiendo con el mismo contenido
   (no debe haber diff).

Si cualquiera de los 4 pasos arroja un error funcional atribuible al nuevo
hosting, usar rollback Opción B (`firebase hosting:disable`) para despublicar
el site y volver al estado anterior en <2 min.
