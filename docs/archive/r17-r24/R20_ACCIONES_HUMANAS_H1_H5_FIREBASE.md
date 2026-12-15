# R20 Acciones Humanas H1-H5 — Firebase

**Fecha:** 2026-12-01
**Frente:** R20 Frente F §13
**Alcance:** acciones de consola Firebase (hosting, Auth, reCAPTCHA, Maps, secrets, comms).
**Ejecutor:** owner/admin Firebase. Claude Code NO ejecuta.
**Diferenciación:** R20 separa Firebase (este doc) de GitHub (`R20_ACCIONES_HUMANAS_H1_H5_GITHUB.md`)
y de los pasos consolidados de R19 (`R20_ACCIONES_HUMANAS_H1_H5_R19.md`).

---

## Resumen de gates

| Gate | Acción | Riesgo | Ventana | Reversible |
|------|--------|--------|---------|-----------|
| H1F | Firebase Auth → Authorized domains (add staging) | bajo | cualquier | sí (remove domain) |
| H2F | reCAPTCHA Enterprise → agregar dominios | bajo | cualquier | sí |
| H3F | Maps JavaScript API → referrers | medio | hora baja | sí (restore anterior) |
| H4F | Secret Manager staging (condicional a G9) | medio | post-G9 OK | sí (delete version) |
| H5F | Comunicación equipo 48h antes del cutover F4-S15 | — | 48h antes | n/a |

---

## H1F — Firebase Auth: Authorized domains

**Objetivo:** permitir que el site staging y el canary hagan sign-in sin bloqueo del SDK.

**Precondición:** proyecto Firebase accesible con rol `Project Owner` o
`Firebase Authentication Admin`.

**NO ejecutar si:** no hay evidencia de que el site staging esté activo y
`firebase hosting:sites:list` lo confirme.

Pasos (idempotentes):

- [ ] H1F.1 Abrir Console → Authentication → Settings → Authorized domains.
- [ ] H1F.2 Verificar que están presentes: `localhost`,
      `<project-id-prod>.firebaseapp.com`, `<project-id-prod>.web.app`.
- [ ] H1F.3 Si falta `<project-id-staging>.web.app`: **Add domain** →
      escribir el valor exacto → Save.
- [ ] H1F.4 Screenshot de la lista final (archivar con fecha; NO commitear al repo).
- [ ] H1F.5 Verificación: desde navegador privado, hacer `signInWithCustomToken`
      contra staging; esperar `auth/unauthorized-continue-uri` NO aparece.

**Rollback:** remover el dominio agregado en Authorized domains.

---

## H2F — reCAPTCHA Enterprise (App Check)

**Objetivo:** permitir App Check en staging sin bloquear producción.

**Precondición:** acceso a Google Cloud Console → Security → reCAPTCHA Enterprise
en el proyecto prod. El key v3 se comparte entre prod y staging solo si el
subdominio de staging está whitelisteado como "domain" del key. Alternativa:
crear un segundo key solo para staging.

**NO ejecutar si:** App Check está en modo `enforce` activo y staging aún no está
registrado — la activación con dominio faltante bloquea el tráfico.

Pasos:

- [ ] H2F.1 Console → Security → reCAPTCHA Enterprise → Keys.
- [ ] H2F.2 Seleccionar el key del site actual (v3, score-based).
- [ ] H2F.3 Si NO existe entry para `<project-id-staging>.web.app`: Edit →
      Domain list → Add domain → Save.
- [ ] H2F.4 Verificar en Firebase Console → App Check → Apps → App Check status.
- [ ] H2F.5 Screenshot del listado de domains con el nuevo entry visible.
- [ ] H2F.6 **Delay esperado:** la propagación tarda ~5-10 min. Esperar antes
      del smoke test con un token real.

**Rollback:** remover el domain del key list. App Check seguirá aceptando el
site prod sin alteración.

---

## H3F — Google Maps JavaScript API — referrers

**Objetivo:** permitir carga del mapa en staging sin filtrar la key a scripts
externos.

**Precondición:** acceso a GCP Console → APIs & Services → Credentials en el
proyecto Firebase. Identificar la key usada por el campo
`window.MAPS_API_KEY` en el bootstrap de la app.

Pasos:

- [ ] H3F.1 Localizar la Maps API key activa (buscar por display name).
- [ ] H3F.2 Edit → Application restrictions → HTTP referrers.
- [ ] H3F.3 Verificar que están: `https://<project-id-prod>.web.app/*`,
      `https://<project-id-prod>.firebaseapp.com/*`.
- [ ] H3F.4 Agregar `https://<project-id-staging>.web.app/*`.
- [ ] H3F.5 Save → esperar propagación (típicamente 1-2 min).
- [ ] H3F.6 Smoke test: cargar `/mapa` en staging; consola NO debe mostrar
      `RefererNotAllowedMapError`.
- [ ] H3F.7 Screenshot de la lista final.

**Rollback:** remover el referrer agregado. El uso en prod continua.

**NO extender a:** keys de Geocoding API (server-side) ni BigQuery data
transfer keys — fuera de alcance.

---

## H4F — Secret Manager staging (condicional a G9 OK)

**Objetivo:** aprovisionar secrets que `getUsersDirectoryCF` (y futuras CFs
staging) consume, sin reusar los de prod.

**Precondición doble (ambas obligatorias):**
1. G9 preflight PASA con autorización explícita (ver `R20_FRENTE_F_F4_VULNS.md`
   §G9 estado).
2. Lista de secrets a replicar está acordada con Mariano. **Por defecto:
   ninguno — staging usa fixtures sin PII.**

**NO ejecutar si:** cualquiera de las precondiciones falla. Copiar secrets de
prod sin acuerdo explícito viola CLAUDE.md §Seguridad.

Pasos (cuando autorizado):

- [ ] H4F.1 Identificar lista exacta de secret IDs necesarios por CF
      staging. Para `getUsersDirectoryCF` sola: **ninguno** adicional (usa
      `FIRESTORE_PROJECT` env implícito).
- [ ] H4F.2 Para cada secret ID: aplicar el comando del runbook operativo
      (set del secret en staging; ingresar valor de staging, NUNCA el de
      prod). El comando exacto vive en el runbook fuera del repo.
- [ ] H4F.3 Verificar existencia del secret via CLI (NO imprimir payload).
- [ ] H4F.4 Documentar el conjunto final en handoff (fuera del repo).

**Rollback:** destruir la última versión del secret en staging segun
procedimiento del runbook operativo (fuera del repo). La destrucción
de la última versión bloquea el call hasta re-set.

**Regla dura:** nunca `cp` ni `echo` de secrets a archivo local. Los valores
viajan solo via stdin del CLI.

---

## H5F — Comunicación equipo 48h antes del cutover

**Objetivo:** avisar a los vendedores (prod) y a quienes usan staging que hay
una ventana de corte.

**NO ejecutar si:** F4 cutover (S15) aún no tiene fecha confirmada.

Plantilla (sin PII, sin credenciales — editable al vuelo):

> **Asunto:** Ventana de cambio — portal vendedores Shimano
>
> Equipo,
>
> Les avisamos que entre `<fecha+hora inicio>` y `<fecha+hora fin>` vamos a
> ejecutar el cambio al nuevo portal de vendedores. Durante la ventana
> pueden ver demoras de hasta 10 minutos; el sistema queda en modo
> solo-lectura las primeras 2 horas para asegurar que no quede carga
> partida entre versiones.
>
> **Qué hacer antes:** terminar los pedidos abiertos y sincronizar sus
> dispositivos (cerrar y volver a abrir la app).
>
> **Qué cambia:** el acceso es por el mismo link; las pantallas y filtros se
> mantienen. El soporte queda `<canal interno>`.
>
> Gracias,
> `<responsable>`

Checklist:

- [ ] H5F.1 Confirmar fecha y hora del corte con owner técnico.
- [ ] H5F.2 Reemplazar los 3 placeholders (`<fecha+hora inicio>`,
      `<fecha+hora fin>`, `<canal interno>`, `<responsable>`).
- [ ] H5F.3 Enviar por canal interno 48h antes.
- [ ] H5F.4 Repetir con texto abreviado 2h antes del inicio.
- [ ] H5F.5 Nota post-ventana 30 min después del cierre.

**Regla dura:** el mensaje NO incluye URLs de staging, IDs de proyecto,
nombres de secrets ni rutas internas de deploy.

---

## Qué NO está en este documento

- Firebase Rules (no cambian en R20).
- Dominios custom (no se dan de alta sites nuevos; `app-legacy-staging`
  queda documentado en `R19_G9_STAGING_PROCEDURE.md` §Fase 1).
- App Check enforce `true` (sigue `false` en los 3 CFs del canary R19).
- Impersonation para debug (no se usa en esta ventana).
