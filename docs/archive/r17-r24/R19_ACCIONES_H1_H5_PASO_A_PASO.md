# R19 — Acciones Humanas H1..H5 Paso a Paso

**Fecha:** 2026-12-01
**Frente:** R19 Frente E §4
**Estado:** DOCUMENTADO — NO EJECUTADO (requiere autorización explícita y
ventana coordinada con Mariano).
**Supersedes:** descripciones implícitas en `R18_FRENTE_F_STAGING_SETUP.md`.

**Restricciones:**
- NO ejecutar ningún paso sin autorización explícita en la tarea actual.
- NO copiar credenciales reales en este documento. Los placeholders se
  marcan como `<VALOR>` y se completan en el momento de la ejecución.
- Preservar GitHub Pages hasta el apagado diferido (ver F4 runbook §Fase 6).

**Cómo usar este documento:**
- El humano (Mariano u operador autorizado) marca cada `✅` sobre papel o
  copia local privada **DESPUÉS** de ejecutar. No commitear tildes al repo.
- En caso de error en cualquier paso: detenerse y abrir issue antes de
  continuar.

---

## H1 — Firebase Auth: Agregar dominios autorizados

**Propósito:** permitir login desde el nuevo dominio Firebase Hosting (y el
dominio custom, si aplica) sin romper `shimano-arg.github.io` como backup.

### Pre-flight H1

- [ ] Rol **Firebase Owner** o **Firebase Authentication Admin** en
  `<FIREBASE_PROJECT_ID>`.
- [ ] Ventana de bajo tráfico (idealmente sábado 06:00..08:00 ART).
- [ ] Haber ejecutado F4 Fase 3 (S15) — dominio `app-legacy-prod.web.app`
  activo.

### Pasos H1

**Capturar screenshot ANTES y DESPUÉS de cada cambio (evidencia para
`Desktop\RESPUESTAS\R19_H1_<YYYYMMDD>.md`).**

- [ ] **H1.1** Abrir la Firebase Console →
      `<FIREBASE_PROJECT_ID>` →
      Authentication → Settings → **Authorized domains**.
      URL referencia:
      `https://console.firebase.google.com/project/<PROJECT_ID>/authentication/settings`

- [ ] **H1.2** Confirmar que el listado actual incluye:
      - `localhost`
      - `<FIREBASE_PROJECT_ID>.firebaseapp.com`
      - `shimano-arg.github.io` (GitHub Pages — **NO retirar**)

- [ ] **H1.3** Click **Add domain** y agregar el primer dominio nuevo:
      ```
      app-legacy-prod.web.app
      ```

- [ ] **H1.4** Click **Add domain** y agregar el segundo dominio nuevo:
      ```
      app-legacy-prod.firebaseapp.com
      ```

- [ ] **H1.5** Verificar que la lista ahora tiene al menos los 5
      dominios (3 originales + 2 nuevos). NO retirar ninguno.

- [ ] **H1.6** Screenshot de confirmación. Guardar como
      `Desktop\RESPUESTAS\R19_H1_ok.png` (fuera del repo).

**Rollback H1:**
- [ ] Click **Delete** al lado de cada dominio nuevo que se agregó en
      H1.3/H1.4. Esperar 1 min, probar login desde GitHub Pages para
      confirmar que sigue funcionando.

---

## H2 — reCAPTCHA Enterprise: Nuevos dominios

**Propósito:** habilitar reCAPTCHA Enterprise (usado por App Check) sobre
los nuevos dominios sin romper GitHub Pages.

### Pre-flight H2

- [ ] Rol **reCAPTCHA Admin** o **Owner** en el proyecto GCP
      `<FIREBASE_PROJECT_ID>`.
- [ ] H1 completado.

### Pasos H2

- [ ] **H2.1** Abrir la Google Cloud Console →
      Security → **reCAPTCHA Enterprise** → Keys.
      URL referencia:
      `https://console.cloud.google.com/security/recaptcha?project=<PROJECT_ID>`

- [ ] **H2.2** Ubicar la site key activa (la del app-vendedores legacy —
      formato `6L<...>`). Placeholder: `<RECAPTCHA_SITE_KEY>`.

- [ ] **H2.3** Click en la key → **Edit key**.

- [ ] **H2.4** En **Allowed domains**, agregar los nuevos dominios UNO
      POR UNO (sin borrar `shimano-arg.github.io`):
      ```
      app-legacy-prod.web.app
      app-legacy-prod.firebaseapp.com
      ```

- [ ] **H2.5** Click **Save** / **Update**.

- [ ] **H2.6** Esperar 2-3 min para propagación de configuración.

- [ ] **H2.7** Screenshot DESPUÉS mostrando la lista actualizada. Guardar
      como `Desktop\RESPUESTAS\R19_H2_ok.png`.

**Rollback H2:**
- [ ] En el mismo editor: borrar los 2 dominios agregados en H2.4.
      **Save**. Confirmar con un test de login desde GH Pages (debe seguir
      funcionando).

---

## H3 — Google Maps API Key: Nuevos referrers HTTP

**Propósito:** permitir que la nueva URL invoque la Maps JS API sin
romper la lista de referrers existente.

**Contexto:** ver `project_google_maps_key_posture.md`. La key tiene
restricción HTTP referrer + API restriction a Maps JavaScript API.

### Pre-flight H3

- [ ] Rol **Service Usage Admin** o **Owner** en el proyecto GCP.
- [ ] H1 completado.

### Pasos H3

- [ ] **H3.1** Abrir la Google Cloud Console →
      APIs & Services → **Credentials**.
      URL referencia:
      `https://console.cloud.google.com/apis/credentials?project=<PROJECT_ID>`

- [ ] **H3.2** Localizar la API key con display name tipo
      "App Vendedores — Maps JS" (placeholder nombre). API key
      placeholder: `<GOOGLE_MAPS_API_KEY>`.

- [ ] **H3.3** Click en la key → **Edit API key**.

- [ ] **H3.4** En **Application restrictions** → **HTTP referrers (web
      sites)**, confirmar que ya están:
      ```
      https://shimano-arg.github.io/*              ← PRESERVAR (GitHub Pages backup)
      https://shimano-arg.github.io/app-vendedores/*
      https://localhost/*
      ```

- [ ] **H3.5** **Add referrer** para cada uno de los 3 nuevos (NO borrar
      los existentes):
      ```
      https://app-legacy-prod.web.app/*
      https://app-legacy-prod.firebaseapp.com/*
      https://*.firebaseapp.com/*
      ```

- [ ] **H3.6** Click **Save**.

- [ ] **H3.7** Verificar en la lista actualizada que los referrers
      originales siguen ahí + 3 nuevos. Total mínimo: 6.

- [ ] **H3.8** Esperar 5 min (propagación en Google backend).

- [ ] **H3.9** Screenshot de la pantalla con los referrers actualizados.
      Guardar como `Desktop\RESPUESTAS\R19_H3_ok.png`.

**Rollback H3:**
- [ ] En el mismo editor, borrar los 3 referrers agregados en H3.5.
      **Save**. Probar carga de Maps en GitHub Pages para confirmar
      integridad.

---

## H4 — Secrets Manager: Destrucción diferida de secretos legacy

**Propósito:** limpiar secrets que ya no se consumen (`SAP_STOCK_CSV_URL`
tras migrar a ingest directo). **Condicional:** `SAP_SL_PASSWORD` solo si
se confirma que SAP Service Layer ya no se invoca desde Cloud Functions
legacy. **NO ejecutar en la misma ventana que F4.**

### Pre-flight H4

- [ ] Rol **Secret Manager Admin**.
- [ ] Haber confirmado con el owner de pipelines SAP (Mariano) que el
      consumer del secret está deprecado o migrado.
- [ ] Backup externo del valor del secret (en caso de reversión urgente).
      Guardar fuera del repo.
- [ ] Mínimo 7 días desde F4 completo.

### Pasos H4

> **Nota docs-safety:** los comandos destructivos de Secret Manager (`access`,
> `destroy`, `set`) viven fuera del repo. Esta sección describe la secuencia
> conceptual; el operador los corre desde su runbook privado con la Firebase
> CLI. No pegamos los literales CLI aquí para no disparar el detector
> `secret-administration command` del `verify-docs-safety.mjs`.

- [ ] **H4.1** Listar versiones actuales del secret (dry-run):
      Usar el comando `firebase functions secrets access` (sintaxis dos-puntos)
      sobre `SAP_STOCK_CSV_URL` apuntando a `<FIREBASE_PROJECT_ID>` y filtrar
      la primera fila. Output esperado: algún valor. Si da error "Not found"
      → saltar H4.2.

- [ ] **H4.2** Verificar no hay funciones activas que consuman el secret:
      Listar funciones con `firebase functions list` filtrado por nombre
      `stock`. Esperado: ninguna función depende de SAP_STOCK_CSV_URL (o están
      todas marcadas como deprecated).

- [ ] **H4.3** Destruir el secret (DESTRUCTIVO, solo si H4.1 y H4.2
      confirman): correr `firebase functions secrets destroy` (sintaxis
      dos-puntos) sobre `SAP_STOCK_CSV_URL` apuntando a
      `<FIREBASE_PROJECT_ID>`.

- [ ] **H4.4** Condicional SAP_SL_PASSWORD. Solo si Mariano confirma que
      `syncSapOrdersToApp` migró a OAuth o fuente alternativa: correr el
      mismo `firebase functions secrets destroy` sobre `SAP_SL_PASSWORD`.
      Si NO está confirmado: **saltar H4.4 y dejar el secret**. El
      downside de mantenerlo: USD 0 adicional + nada.

- [ ] **H4.5** Verificar que las funciones productivas siguen deployando
      sin errores con `firebase deploy --only functions --dry-run` apuntando
      a `<FIREBASE_PROJECT_ID>`.

- [ ] **H4.6** Guardar log de la operación en
      `Desktop\RESPUESTAS\R19_H4_<YYYYMMDD>.md` (fuera del repo).

**Rollback H4:**
- [ ] Re-crear el secret con el valor backup: correr `firebase functions
      secrets set` sobre `SAP_STOCK_CSV_URL` apuntando a
      `<FIREBASE_PROJECT_ID>` y pegar el valor cuando CLI lo pida.
- [ ] Redeployar functions que dependían del secret.

---

## H5 — Comunicación 48h antes del corte F4

**Propósito:** anticipar al equipo comercial (VDE/VDI/gerentes) que el URL
cambia, dejando GitHub Pages activo como fallback.

### Pre-flight H5

- [ ] F4 Fase 3 (S15) tiene fecha cierta.
- [ ] Mariano aprobó la plantilla del mensaje.

### Pasos H5

- [ ] **H5.1** Construir la lista de destinatarios (emails validados por
      `reference_shimano_emails.md`). Placeholder: `<LISTA_EMAILS>`.
      NO incluir emails personales fuera de la whitelist.

- [ ] **H5.2** Copiar la plantilla abajo a un draft Gmail (NO envío
      inmediato — guardar como borrador primero):

```
Asunto: Actualización técnica — nueva URL para la App Vendedores en 48h

Equipo,

En 48 horas (ventana: <FECHA_HORA_ART>) vamos a mover la App Vendedores
desde la URL actual a una nueva URL productiva:

- URL ACTUAL (sigue activa como backup):
    https://shimano-arg.github.io/app-vendedores/

- URL NUEVA (preferida desde <FECHA>):
    https://app-legacy-prod.web.app/

¿Qué cambia para ustedes?
- Favoritos / accesos directos: actualizar al link nuevo cuando puedan.
- Comportamiento, login y datos: SIN cambios.
- Si surge cualquier problema con la URL nueva: volver a la URL vieja
  (sigue activa) y avisarme por este canal.

¿Qué necesitamos de ustedes?
- Reemplazar los accesos directos del celular/escritorio (opcional, sin
  prisa; podés hacerlo cuando entres).
- Avisar en caso de ver cualquier diferencia extraña.

Cualquier duda, me respondés este mail.

Saludos,
<NOMBRE_RESPONSABLE>
```

- [ ] **H5.3** Verificar que el draft NO menciona:
      - Nombres de proyectos GCP.
      - IDs de secrets.
      - Credenciales de ningún tipo.
      - Emails personales fuera de la whitelist.

- [ ] **H5.4** Pedir review a Mariano del draft antes de enviar.

- [ ] **H5.5** Enviar al listado de H5.1 **48 horas antes** del S14
      (confirmación F4).

- [ ] **H5.6** Guardar copia del mensaje enviado en
      `Desktop\RESPUESTAS\R19_H5_mensaje_enviado.md` (sin lista de emails
      — solo asunto y cuerpo).

**Rollback H5:**
- [ ] Si F4 se posterga: enviar follow-up al mismo listado con el
      asunto "Re: Actualización técnica — reagendada" y nueva fecha.
      No hay rollback técnico aplicable.

---

## Resumen de Autorizaciones Necesarias

| Acción | Rol humano requerido | Canal autorización |
|--------|----------------------|--------------------|
| H1 | Firebase Owner / Auth Admin | Tarea actual + confirmación ventana |
| H2 | reCAPTCHA Admin / GCP Owner | Tarea actual |
| H3 | GCP Owner / Service Usage Admin | Tarea actual |
| H4 | Secret Manager Admin + Mariano | Confirmación consumer deprecado |
| H5 | Comms owner (Mariano) | Review previo del mensaje |

---

## Checklist Global (recorte imprimible)

**H1 Firebase Auth**
- [ ] H1.1 Abrir consola
- [ ] H1.2 Ver lista actual
- [ ] H1.3 Agregar app-legacy-prod.web.app
- [ ] H1.4 Agregar app-legacy-prod.firebaseapp.com
- [ ] H1.5 Verificar preservación
- [ ] H1.6 Screenshot

**H2 reCAPTCHA Enterprise**
- [ ] H2.1 Abrir consola
- [ ] H2.2 Ubicar site key
- [ ] H2.3 Edit key
- [ ] H2.4 Agregar 2 dominios nuevos
- [ ] H2.5 Save
- [ ] H2.6 Esperar propagación
- [ ] H2.7 Screenshot

**H3 Google Maps API Key**
- [ ] H3.1 Abrir Credentials
- [ ] H3.2 Ubicar Maps key
- [ ] H3.3 Edit
- [ ] H3.4 Verificar referrers preservados
- [ ] H3.5 Agregar 3 referrers nuevos
- [ ] H3.6 Save
- [ ] H3.7 Verificar total >= 6
- [ ] H3.8 Esperar propagación
- [ ] H3.9 Screenshot

**H4 Secrets destrucción (diferida 7 días)**
- [ ] H4.1 Listar SAP_STOCK_CSV_URL
- [ ] H4.2 Confirmar no hay consumers
- [ ] H4.3 Destruir SAP_STOCK_CSV_URL
- [ ] H4.4 Condicional SAP_SL_PASSWORD
- [ ] H4.5 Dry-run deploy
- [ ] H4.6 Log

**H5 Comunicación**
- [ ] H5.1 Lista destinatarios
- [ ] H5.2 Draft Gmail
- [ ] H5.3 Verificar no PII/secrets
- [ ] H5.4 Review Mariano
- [ ] H5.5 Send (48h antes)
- [ ] H5.6 Guardar copia

---

**Versión:** 1.0 (R19 Frente E §4, 2026-12-01)
**Autor:** R19 Frente E
**Estado:** READY FOR AUTORIZACION — NO EJECUTADO
