# R21 H1F-H5F — Acciones humanas Firebase (reescritura secuencial)

**Fecha:** 2026-12-02 · **Frente:** R21 §12
**Reemplaza:** no reemplaza `R20_ACCIONES_HUMANAS_H1_H5_FIREBASE.md`; lo
complementa con una vista linealizada paso-a-paso y con la comunicación
corregida para la nueva URL.

Este documento es **Firebase-only**. Los H1G-H5G GitHub están en
`R20_ACCIONES_HUMANAS_H1_H5_GITHUB.md` y no se modifican en R21.

---

## Panorámica

| Paso | Precondición | Acción | Output esperado | Rollback |
|------|-------------|--------|-----------------|----------|
| H1F-01 | H1F-00 OK | Agregar dominio staging a Auth | lista Authorized domains incluye `app-legacy-staging.web.app` | remove domain |
| H1F-02 | H1F-01 OK | Agregar `app-vendedores-staging.web.app` | lista incluye los 2 staging | remove domain |
| H2F-01 | H1F-02 OK | Agregar dominios a reCAPTCHA Enterprise key | lista domains del key incluye ambos staging | remove domain del key list |
| H3F-01 | H2F-01 OK | Agregar referrers a Maps JavaScript API key | HTTP referrers incluye `https://app-legacy-staging.web.app/*` y `.../app-vendedores-staging.web.app/*` | remove referrer |
| H4F-01 | G9 OK + lista acordada | (**condicional, default NO**) set secrets staging | version 1 del secret existe | destroy version 1 |
| H5F-01 | F4-S15 fecha confirmada | T-48h: comunicación equipo | mensaje enviado por canal interno | n/a (comms) |
| H5F-02 | T-02h antes | T-02h: comunicación equipo recortada | mensaje enviado | n/a |
| H5F-03 | post-S22 OK | T+30min: nota post-ventana | mensaje enviado | n/a |

Precondición común H1F-H3F: rol `Project Owner` o admin específico de cada
servicio en el **project PROD** (`app-vendedores-shimano`) — la mayoría
de las APIs son por-project y sirven ambos sites staging+prod cuando
están en el mismo project. Si el equipo mantiene keys separadas por
project, repetir cada paso también en `app-vendedores-staging`.

---

## H1F — Firebase Auth: Authorized domains

**Precondición H1F-00:** sesión en Console Firebase del project
`app-vendedores-shimano` con permiso `Firebase Authentication Admin`.

### H1F-01 Agregar `app-legacy-staging.web.app`

- **Acción:** Console → Authentication → Settings → **Authorized domains** →
  **Add domain** → ingresar `app-legacy-staging.web.app` → Save.
- **Output esperado:** la lista muestra `localhost`, `app-vendedores-shimano.firebaseapp.com`,
  `app-vendedores-shimano.web.app`, `app-legacy-staging.web.app`.
- **Rollback:** click en el `×` al lado del dominio.

### H1F-02 Agregar `app-vendedores-staging.web.app`

- **Acción:** mismo flujo con `app-vendedores-staging.web.app`.
- **Output esperado:** 5 dominios en total (3 prod + 2 staging).
- **Rollback:** idem H1F-01.

**Verificación:** desde un navegador privado, cargar
`https://app-legacy-staging.web.app`, hacer login con un usuario fixture.
La consola **no** debe mostrar `auth/unauthorized-continue-uri`.

---

## H2F — reCAPTCHA Enterprise

**Precondición H2F-00:** acceso a GCP Console →
`https://console.cloud.google.com/security/recaptcha` en el project que
aloja el key (default: `app-vendedores-shimano`).

### H2F-01 Agregar dominios staging al key

- **Acción:** seleccionar key v3 score-based activo → Edit → Domains →
  agregar `app-legacy-staging.web.app` y
  `app-vendedores-staging.web.app` → Save.
- **Output esperado:** la lista muestra prod + 2 staging.
- **Delay:** propagación ~5-10 min antes del smoke test.
- **Rollback:** Edit → remover los dominios staging → Save.

**NO ejecutar si:** App Check está en `enforce=true` **y** staging aún no
está en el key (bloquea el tráfico). En R21 el flag sigue `enforceAppCheck:
false` en los 3 CFs del canary (ver referencia R19), por eso H2F es seguro.

---

## H3F — Google Maps JavaScript API — referrers

**Precondición H3F-00:** acceso a GCP Console → APIs & Services → Credentials
del project `app-vendedores-shimano`. La key activa es la referenciada por
`window.MAPS_API_KEY` en el bootstrap de `index.html`.

### H3F-01 Agregar referrers staging

- **Acción:** seleccionar la key → Application restrictions → HTTP referrers
  → Add → `https://app-legacy-staging.web.app/*` y
  `https://app-vendedores-staging.web.app/*` → Save.
- **Output esperado:** la lista muestra prod + 2 staging.
- **Delay:** 1-2 min.
- **Rollback:** remover los referrers staging.

**Verificación:** cargar `/mapa` en staging; consola **no** debe mostrar
`RefererNotAllowedMapError`.

**NO extender a:** keys de Geocoding server-side (las usa el backend con
restricción distinta) ni keys de BigQuery Data Transfer.

---

## H4F — Secret Manager staging (condicional)

**Precondición H4F-00 (doble):**
1. G9 preflight PASS **y** OK explícito de Mariano para el deploy.
2. Lista de secrets a replicar está acordada.
   **Default R21: ninguno adicional.** `getUsersDirectoryCF` NO declara
   `secrets: [...]` (verificado R21, ver `R21_G9_STAGING_PREFLIGHT.md`).

### H4F-01 (solo si se acuerda replicar algún secret)

- **Acción:** usar el runbook operativo externo al repo para `set`
  por stdin del CLI (NUNCA `echo` ni archivo intermedio).
- **Regla dura:** nunca copiar el valor de prod a staging. Generar uno
  independiente (ej. nuevo `SAP_SL_PASSWORD` en el project staging si en
  un futuro se extiende la CF).
- **Output esperado:** `gcloud secrets versions list <SECRET> --project
  app-vendedores-staging` muestra `version=1 state=enabled`.
- **Rollback:** `gcloud secrets versions destroy 1 --secret <SECRET>
  --project app-vendedores-staging`.

**R21 default:** H4F-01 **NO se ejecuta**. El preflight G9 declara que
no hay secret pendiente.

---

## H5F — Comunicación al equipo (URL corregida)

**NO ejecutar si:** F4-S15 (`firebase deploy --only hosting --project
default`) aún no tiene fecha confirmada.

### Plantilla T-48h (asunto + cuerpo)

> **Asunto:** Ventana de cambio — portal vendedores Shimano
>
> Equipo,
>
> Entre `<FECHA_HORA_INICIO>` y `<FECHA_HORA_FIN>` (hora de Buenos Aires)
> vamos a ejecutar el cambio al nuevo portal de vendedores. Durante la
> ventana pueden ver demoras de hasta 10 minutos; las primeras 2 horas
> el sistema queda en modo solo-lectura para asegurar que no quede carga
> partida entre versiones.
>
> **Qué hacer antes:** terminá los pedidos abiertos, dejá tus
> dispositivos con batería y cerrá y volvé a abrir la app al menos una vez
> entre hoy y el inicio de la ventana.
>
> **Nueva URL:** `https://app-vendedores-shimano.web.app`.
> Guardala en favoritos. El link anterior sigue funcionando como respaldo
> durante los primeros días post-cambio.
>
> **Qué cambia:** las pantallas, filtros y el usuario/clave se mantienen.
> La carga de pedidos, visitas y rendiciones queda igual.
>
> El soporte queda `<CANAL_INTERNO>`.
>
> Gracias,
> `<RESPONSABLE>`

**Reglas del mensaje:**
- La frase "el acceso es por el mismo link" del template R20 queda
  **eliminada**. En R21 se aclara que la URL cambia (ver
  `R21_DOMINIOS_DIFERENCIADOS.md`).
- NO adjuntar project IDs, site IDs ni nombres de secrets.
- NO adjuntar URLs staging — son internas al equipo técnico.

### H5F-01 Envío T-48h

- **Acción:** enviar por canal interno 48h antes de `<FECHA_HORA_INICIO>`.
- **Rollback:** nota aclaratoria si la ventana se mueve.

### H5F-02 Envío T-02h

- **Acción:** mensaje recortado reutilizando el cuerpo, agregando "comenzamos
  en 2hs" al principio.

### H5F-03 Nota post-ventana T+30min

- **Acción:** mensaje de 1-2 líneas confirmando que el sistema está
  operativo y que, si notan algo raro, escriban al canal.

---

## Qué NO está en este documento

- Firebase Rules (no cambian en R21).
- Alta de sites nuevos (ya existen todos los necesarios, verificado en
  `R21_DOMINIOS_DIFERENCIADOS.md`).
- Rotación de secrets prod (fuera del alcance R21).
- Comando `firebase hosting:channel:deploy` para previews (si hace falta,
  ver documentación oficial del CLI).
