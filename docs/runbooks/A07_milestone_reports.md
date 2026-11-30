# Runbook A07 — Milestone Reports

Canal automatizado para enviar informes de hito al equipo de gobierno del
proceso MODERNIZACION_MASTER. El contenido se pega directo en los inputs del
`workflow_dispatch`; el workflow **no lee archivos locales** ni carga
documentación privada desde el repo.

- Workflow: `.github/workflows/send-milestone-report.yml`
- Script de envío: `scripts/governance/send_milestone_report.py`
- Script de lint previo: `scripts/governance/validate_milestone_inputs.py`
- Tests: `tests/python/test_send_milestone_report.py`

## Alcance

Enviar un correo con:

- Metadata del hito (id, estado, nombre, revisión, timestamp UTC).
- Resumen ejecutivo pegado en el input `resumen` (texto plano, ≤ 8000 chars).
- Opcionalmente, el SHA-256 de un paquete de evidencia (el paquete **no** se
  adjunta ni se expone — sólo el hash).

Los destinatarios están **harcodeados** en el workflow:

- interno: cuenta corporativa autorizada.
- externo (A08): cuenta personal autorizada.

El workflow jamás acepta destinatarios arbitrarios como input.

## Pre-requisitos

- Secret `GMAIL_APP_PASSWORD` cargado en el repo (ya existente, usado por los
  otros `send-*.yml`).
- Para enviar a destinatario externo, el secret `A08_EXTERNO_AUTORIZADO` debe
  existir (valor cualquiera — basta con que esté cargado). Si falta:
  - `destinatario_tipo=externo` → el workflow falla antes de enviar.
  - `destinatario_tipo=ambos`   → el workflow degrada a sólo interno y loguea
    warning.

## Cómo disparar un envío (vía GitHub Actions UI)

1. Abrir Actions → `Send Milestone Report (A07)`.
2. Click en **Run workflow**.
3. Completar los inputs:
   - `hito_id`: identificador corto, chars `[A-Za-z0-9._-]`, máx 64.
   - `estado`: `PREPARADO`, `BLOQUEADO`, `CERRADO`, `PARCIAL` o `FAILED`.
   - `nombre`: descripción corta (≤ 200 chars).
   - `resumen`: resumen ejecutivo sanitizado (≤ 8000 chars). **No pegar
     credenciales, tokens, nombres completos de clientes, ni documentación
     restringida**. El validador rechaza patrones obvios (claves privadas,
     tokens AWS/GitHub, `rm -rf`, scripts HTML, etc.) pero la responsabilidad
     de no filtrar es del operador.
   - `destinatario_tipo`: `interno`, `externo` o `ambos`.
   - `revision`: `r1`, `r2`, etc. Chars `[A-Za-z0-9._-]`, máx 16. Sirve para
     distinguir reenvíos del mismo hito.
   - `manifest_sha`: opcional. Si se usa, pegar el SHA-256 en hex (64 chars)
     del paquete de evidencia **sin pegar el paquete**.
4. Run → esperar a que los 3 steps terminen en verde.

## Cómo disparar vía `gh` CLI

```bash
gh workflow run send-milestone-report.yml \
  -f hito_id=H1-F0 \
  -f estado=PREPARADO \
  -f nombre="Test de canal" \
  -f resumen="Test de canal YYYY-MM-DD. Sin información sensible. Confirmar recepción." \
  -f destinatario_tipo=interno \
  -f revision=r1
```

Para la prueba controlada inicial autorizada por Mariano (§3), usar
exactamente ese `resumen` y `destinatario_tipo=interno`.

## Validaciones aplicadas

El script `validate_milestone_inputs.py` falla con exit 2 si:

- `hito_id` o `revision` tienen chars fuera de `[A-Za-z0-9._-]`, están vacíos o
  exceden su límite.
- `estado` no está en la whitelist.
- `nombre` vacío o > 200 chars.
- `resumen` vacío, > 8000 chars o contiene cualquiera de los patrones de la
  lista defensiva (ver `_INJECTION_PATTERNS` en `send_milestone_report.py`).
- `manifest_sha` no vacío y no es hex 64 chars.
- `MAIL_TO` contiene un destinatario fuera de la whitelist.

## Idempotencia

### Capa 1 — Hash en el mail

El script calcula `SHA-256(hito_id | revision | resumen)` y lo imprime como
`idempotency_hash` en el log del step de envío. También aparece como línea
`Idempotency: <hash>` en el cuerpo del mail.

Para detectar duplicados manualmente:

1. Buscar en el historial del workflow (Actions UI) el hash correspondiente.
2. Si el mismo `(hito_id, revision)` ya fue enviado con el mismo `resumen`, el
   hash será idéntico.
3. Para re-enviar con ajustes, bumpear `revision` (`r1` → `r2`).

### Capa 2 — Concurrencia en vuelo

`concurrency.group` en el workflow bloquea envíos concurrentes de la misma
tripleta `hito_id + revision + destinatario_tipo` (safety contra doble-click).
Aplica SOLO a runs simultáneos, no a secuenciales.

### Capa 3 — Persistencia entre runs (R8 §12)

El runner GHA es efímero: entre invocaciones del workflow no persiste nada
automáticamente. Para evitar que dos invocaciones consecutivas con los
mismos inputs envíen el mail dos veces, usamos **GitHub Actions cache**
(`actions/cache`) como store persistente ligero:

1. **Compute key**: `milestone-<16hex-hash>-<YYYYMMDD>` donde el hash es
   `SHA-256(hito_id|revision|resumen)[:16]` y la fecha es UTC. La key rota
   diariamente — si querés forzar re-envío al día siguiente con los mismos
   inputs, no hace falta bumpear la revisión.
2. **Restore**: antes de enviar, `actions/cache/restore` intenta materializar
   un "marker file" JSON en `$RUNNER_TEMP/milestone-marker.json`.
3. **Check**: el script `milestone_idempotency.py check` lee el marker. Si
   existe y tiene menos de 24h, devuelve exit 42 → el workflow marca
   `skip=true` y el step de envío se omite.
4. **Write + Save**: post-envío OK, se escribe el marker + se guarda al
   cache (`actions/cache/save`).

**Por qué NO Firestore**: el secret `FIREBASE_SERVICE_ACCOUNT` es de
producción (R8 restricción "NO conectar a datos reales"). GH cache es
nativo, persistente entre runs, no requiere credenciales extra, y el TTL
automático de inactividad (7 días) es suficiente para esta carga.

**Comportamiento ante fallos**: si el envío SMTP falla, el step de "Write
marker" tiene `if: steps.send.outcome == 'success'` — NO escribe marker →
el próximo retry puede enviar sin bloqueo (retry seguro).

**Ventana crítica**: entre el envío SMTP OK y el write del marker, hay
unos segundos de riesgo donde un retry simultáneo podría re-enviar. El
`concurrency.group` (capa 2) cierra esa ventana para runs simultáneos. Dos
clicks secuenciales con delta < 1-2s también están protegidos por el
`actions/cache/save` que es rápido.

## Diseño anti-exposición

- `permissions: contents: read` — el workflow no tiene write a nada.
- Secrets pasados sólo como env vars, nunca en inputs ni en logs.
- Logs imprimen únicamente metadata + hash + counts. Nunca imprimen el
  resumen ni los destinatarios individuales (sólo el conteo).
- No se generan artifacts con contenido del mail.
- Body del mail es texto plano (sin HTML) para reducir superficie XSS en
  clientes de correo.
- Los destinatarios están harcodeados en el YAML (lista pública sanitizada).
  Un PR que intente ampliar la whitelist requiere revisión.

## Verificación post-envío

1. Confirmar recepción en la bandeja del destinatario (asunto empieza con
   `[Milestone][<ESTADO>]`).
2. Contrastar `Idempotency` del mail con el del log del workflow.
3. Si `destinatario_tipo=ambos` y A08 estaba cargado, confirmar que llegó a
   los dos; si sólo llegó a interno, revisar warning del step `Resolve
   recipients`.

## Troubleshooting

- `FAIL hito_id contiene char inválido` → chars fuera de `[A-Za-z0-9._-]`.
- `FAIL estado inválido` → usar exactamente uno de los 5 estados en mayúscula.
- `FAIL resumen contiene patrón sospechoso bloqueado: ...` → remover el
  patrón o re-escribir el resumen sin secretos / HTML / comandos.
- `FAIL destinatario no autorizado` → implica que alguien tocó
  `steps.resolve` sin actualizar la whitelist del script. Revisar diff.
- `SMTP error: ...` → verificar que `GMAIL_APP_PASSWORD` siga válido en la
  cuenta Gmail (los app passwords se revocan cuando se cambia el password
  principal).

## Rollback

El canal es append-only (envía mail). Para "revertir" un envío mal hecho, no
hay rollback técnico: mandar un segundo mail con revisión bumpeada y estado
`FAILED` + nota de corrección.

Para desactivar el canal temporalmente: deshabilitar el workflow desde la UI
de Actions. Los `send-*.yml` existentes no se ven afectados.
