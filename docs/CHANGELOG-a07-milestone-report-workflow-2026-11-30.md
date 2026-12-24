# CHANGELOG — A07 Milestone Report Workflow (2026-11-30)

### Governance A07 — workflow dedicado `send-milestone-report.yml`

**Version**: (branch `feat/a07-send-milestone-report-20261130`, pre-merge)

**Archivos nuevos**:
- `.github/workflows/send-milestone-report.yml`
- `scripts/governance/send_milestone_report.py`
- `scripts/governance/validate_milestone_inputs.py`
- `tests/python/test_send_milestone_report.py`
- `docs/runbooks/A07_milestone_reports.md`
- `docs/CHANGELOG-a07-milestone-report-workflow-2026-11-30.md` (este archivo)

**Motivacion**: autorizacion Mariano 2026-11-30 §3 — habilitar canal A07 para
enviar informes de hitos del proceso de gobierno `MODERNIZACION_MASTER` a
destinatarios autorizados (interno + externo A08), con validacion estricta y
sin exponer documentacion privada local en el repo ni en los workflows.

**Antes**:
No existia un canal dedicado. El step `Notify failure` del workflow
`sync-sap-catalog-stock.yml` demostro el 2026-11-30 11:49Z que el patron
`smtplib + GMAIL_APP_PASSWORD` desde el remitente bot funciona.
Los otros `send-*.yml` del repo (`send-rendiciones-email`,
`send-stock-snapshot-email`, `send-pachi-coverage`, `send-tablero-sar`) usan
el mismo patron pero cada uno con logica de negocio propia, no reutilizable
para informes sanitizados de hito.

**Problema**:
- GitHub Actions no tiene acceso a rutas locales de Windows (ej.
  `C:\...\RESPUESTAS\MODERNIZACION_MASTER`); el canal no puede depender de
  archivos locales.
- La documentacion privada no puede subirse al repo publico para facilitar
  envios (restriccion explicita Mariano §3).
- Cualquier canal que acepte texto libre para incluir en un mail es potencial
  vector de inyeccion (XSS en clientes, exfil de tokens accidental, prompt
  injection downstream si algun agente consume el mail).
- Un workflow de envio con destinatarios como input arbitrario es un vector
  de abuso trivial para quien pueda disparar `workflow_dispatch`.

**Cambio**:

1. **Workflow** (`send-milestone-report.yml`):
   - `workflow_dispatch` con 7 inputs: `hito_id`, `estado` (choice de 5),
     `nombre`, `resumen` (<=8000 chars), `destinatario_tipo` (choice de 3),
     `revision`, `manifest_sha` (opcional, hex 64).
   - `permissions: contents: read` solamente.
   - `concurrency.group: hito_id+revision+destinatario_tipo` con
     `cancel-in-progress: false` para prevenir dobles-envios accidentales
     sin cancelar uno legitimo en curso.
   - Step `Resolve recipients`: traduce `destinatario_tipo` a destinatarios
     HARDCODED (interno y externo A08 son constantes en el YAML). Requiere
     secret `A08_EXTERNO_AUTORIZADO` para habilitar externo; si falta,
     `externo` falla y `ambos` degrada a interno-only + warning.
   - Step `Validate inputs (lint)`: corre
     `scripts/governance/validate_milestone_inputs.py` ANTES del envio para
     fallar rapido. No requiere el secret.
   - Step `Send milestone email`: corre
     `scripts/governance/send_milestone_report.py` que replica las mismas
     validaciones + envia por SMTP SSL.

2. **Script de envio** (`scripts/governance/send_milestone_report.py`):
   - Recibe TODO el contenido por env vars (nunca lee archivos locales ni
     secretos de disco).
   - Validadores exportados y reutilizados por el lint:
     `validate_safe_id`, `validate_estado`, `validate_nombre`,
     `validate_resumen`, `validate_manifest_sha`, `validate_recipients`.
   - Patrones de inyeccion defensivos (`_INJECTION_PATTERNS`): `rm -rf`,
     `$(curl|wget`, `` `curl|wget ``, `<script>`, `javascript:`,
     `data:text/html`, `/etc/passwd`, `/etc/shadow`, `ssh-rsa `, headers de
     clave privada RSA/OpenSSH, prefijos de token AWS/GitHub/Google/Slack.
   - Whitelist dura de destinatarios: solo las 2 cuentas autorizadas
     (interno Shimano y externo A08). Las direcciones viven en el codigo
     Python como constantes; este CHANGELOG no las lista (la regla de
     docs-safety del repo bloquea emails en markdown).
   - `compute_idempotency_hash(hito_id, revision, resumen)` -> SHA-256 hex
     para detectar duplicados manualmente via UI de Actions o body del mail.
   - SMTP via `smtplib.SMTP_SSL("smtp.gmail.com", 465)` (patron reutilizado
     de `send_rendiciones_email.py` linea 565-567).
   - Body de texto plano (sin HTML) con header de metadata + divisor +
     resumen tal cual + footer con link al runbook.
   - Exit codes: 0 ok, 2 input invalido, 3 secret ausente, 4 SMTP error.
   - Flag `DRY_RUN` para testing local sin secret cargado.

3. **Lint pre-envio** (`validate_milestone_inputs.py`):
   - Standalone, importa los validadores del script hermano para DRY.
   - Falla rapido en el workflow antes de intentar SMTP.
   - Imprime solo `[validate] OK <metadata minima>` o el error exacto.

4. **Tests** (`tests/python/test_send_milestone_report.py`):
   - 40 tests, unittest (compatible con el bucle
     `python3 tests/python/test_*.py` del CI `test-and-lint.yml`).
   - Cubre los 3 casos obligatorios (valido, invalido, inyeccion) + bordes:
     whitelist de destinatarios, hash de idempotencia estable y sensible a
     los 3 componentes, construccion de subject/body, smoke SMTP con mock,
     main() end-to-end en dry-run.
   - No toca red, no requiere secret, no deja artifacts.

5. **Runbook** (`docs/runbooks/A07_milestone_reports.md`):
   - Como disparar via UI y `gh` CLI.
   - Validaciones aplicadas y como diagnosticar fallos.
   - Mecanismo de idempotencia explicito.
   - Diseno anti-exposicion documentado.
   - Troubleshooting + rollback.

**Por que**:
- Patron `smtplib + GMAIL_APP_PASSWORD` ya validado tecnicamente el mismo
  2026-11-30 11:49Z (step `Notify failure` de `sync-sap-catalog-stock.yml`).
  Reutilizar reduce superficie de novedad.
- Validacion en dos pasos (lint standalone + validacion dentro del script de
  envio) garantiza que ambas rutas comparten logica DRY — no hay forma de
  bypassear el lint y llegar al envio con un input peligroso.
- Destinatarios hardcodeados en el YAML (no input) eliminan el vector
  "disparo workflow_dispatch para enviar a attacker@...". El secret
  `A08_EXTERNO_AUTORIZADO` controla el ultimo kill-switch para externo.
- Lista `_INJECTION_PATTERNS` es minima (20 items) a proposito: es filtro
  de "primera linea", no WAF. El mail es texto plano y los destinatarios son
  conocidos, por lo que el riesgo real de inyeccion es bajo — pero bloquear
  los patrones mas obvios tapa casos accidentales (ej. operador que pega sin
  darse cuenta una API key en el resumen).
- Idempotencia por hash en lugar de issue tracker: no requiere Firestore ni
  state externo. El hash queda en logs de Actions y en el body del mail, lo
  suficiente para detectar duplicados manualmente. Si se pide upgrade formal
  en el futuro, el hash ya existe para persistirlo.
- Permisos minimos (`contents: read`) impiden que un atacante que gane
  control del runner pueda crear releases, pushear tags, modificar PRs, etc.
- Alternativa descartada 1: usar `send-rendiciones-email.yml` existente con
  modo flag. Descartado porque mezcla logica de negocio (Firestore query de
  rendiciones) con logica de informe libre — riesgo de regresion cruzada.
- Alternativa descartada 2: `repository_dispatch` + payload JSON. Descartado
  porque GitHub loguea el payload de `repository_dispatch` en la UI de la
  corrida, lo que expondria el resumen en logs publicos. `workflow_dispatch`
  con inputs los oculta en los logs del step a menos que el script los
  imprima explicitamente (y aqui no lo hace).

**Verificacion**:
- `python tests/python/test_send_milestone_report.py` -> 40/40 OK (0.044s).
- Smoke local del validador: input valido -> exit 0, input con `rm -rf` ->
  exit 2 con mensaje `patron sospechoso bloqueado: 'rm -rf'`.
- Smoke local del script completo en dry-run con input valido -> exit 0,
  log `DRY_RUN=true -> no se envia mail. OK.`.
- YAML parseado con PyYAML: estructura ok, 7 inputs, 5 steps, concurrency y
  permisos correctos.
- Pre-push gate (biome + tsc + unit tests) no aplica porque los cambios son
  todos Python/YAML/MD (el hook filtra por extensiones JS/TS).
- CI `test-and-lint.yml` paso "Python tests" corre
  `python3 tests/python/test_*.py` en bucle; el test nuevo se suma a la
  lista automaticamente.

**Prueba controlada pendiente** (Mariano debe ejecutar):
Via `gh workflow run send-milestone-report.yml -f hito_id=H1-F0 -f estado=PREPARADO -f nombre="Test de canal" -f resumen="Test de canal 2026-11-30. Sin informacion sensible. Confirmar recepcion." -f destinatario_tipo=interno -f revision=r1`.
El agente NO ejecuto el workflow — queda listo para disparo manual.

**Rollback**:
Safe. El canal es append-only (manda mails). Para desactivar temporalmente,
deshabilitar el workflow desde Actions UI. Los `send-*.yml` existentes no se
ven afectados. Si se quiere eliminar completamente, un `git revert` del PR
borra los 6 archivos nuevos sin impactar codigo existente (no se modifico
ningun archivo del repo, todos son adiciones).

---

### Follow-up: idempotencia persistente entre runs (R8 §12, 2026-11-30)

**Archivos nuevos**:
- `scripts/governance/milestone_idempotency.py` (modulo + CLI 3 subcomandos)
- `tests/python/test_milestone_idempotency.py` (29 tests stdlib)

**Archivos modificados**:
- `.github/workflows/send-milestone-report.yml` (+5 steps: compute-key,
  cache-restore, check, write-marker, cache-save + summary)
- `docs/runbooks/A07_milestone_reports.md` (seccion "Idempotencia" ampliada
  a 3 capas).

**Problema identificado**:
Entre invocaciones del workflow, el runner GHA es efimero. Las capas
existentes (hash en el mail + concurrency group) protegen contra duplicados
simultaneos pero NO contra re-envios secuenciales: doble click, retries
manuales, auto-dispatch con los mismos inputs. Riesgo real: duplicacion de
mails de hito a Mariano.

**Alternativas evaluadas**:
1. Firestore `notification_idempotency`: el secret `FIREBASE_SERVICE_ACCOUNT`
   es de PROD; escribir markers de gobierno a una coleccion prod viola la
   restriccion R8 "NO conectar a datos reales".
2. GH artifacts con nombre fijo: no son indexables por key; requieren
   descarga + parse manual via API. Mas codigo, menos robusto.
3. **Elegido: GH Actions cache** (`actions/cache`). Nativo, persistente
   entre runs (TTL 7d por inactividad), indexable por key deterministica,
   zero credenciales extra, zero costo operativo.

**Diseno**:
- `compute-key` deriva `milestone-<16hex(SHA256(hito|rev|resumen))>-<YYYYMMDD-UTC>`.
- Marker file JSON en `$RUNNER_TEMP/milestone-marker.json` con metadata
  (NO contiene el resumen completo — solo hash para preservar privacidad).
- `check` lee marker y devuelve exit 42 si existe y tiene <24h (`skip=true`).
- `write` crea marker post-envio OK (atomic via `os.replace`).
- Step de write tiene `if: steps.send.outcome == 'success'` — no escribe
  marker si el envio fallo, permitiendo retry seguro.

**Prueba local**:
- 29 unit tests nuevos (`test_milestone_idempotency.py`): compute-key
  (9), check (8), write (5), CLI E2E (7). Stdlib unittest + subprocess.
- 40 tests originales de `test_send_milestone_report.py`: sin regresion.
- Ejecutado: `python3 tests/python/test_milestone_idempotency.py` → OK en
  ~2s con 29/29 PASS.

**Compatibilidad hacia atras**:
- Si `actions/cache` esta deshabilitado en el repo, el step restore
  simplemente no materializa el marker → `check` devuelve `skip=false` →
  envio procede normalmente. Degradacion elegante.
- El hash en el mail (capa 1) sigue funcionando sin cambios para
  deduplicacion manual.

**Limitaciones conocidas**:
- Ventana crítica: entre SMTP OK y cache-save hay 1-3 segundos donde dos
  runs secuenciales podrian duplicar. El `concurrency.group` cierra esto
  para runs simultaneos. En practica, un humano no clickea dos veces en
  <3s sin darse cuenta.
- La rotacion por dia UTC implica que el MISMO payload enviado el
  2026-11-30 23:59Z y el 2026-12-01 00:01Z genera DOS mails — por diseño,
  para permitir re-envios diarios sin cambiar la revision. Si se quiere
  bloquear tambien cross-day, bumpear TTL a 7d y setear
  `date_bucket_hours=168`.

**Rollback del follow-up**:
Revertir los 3 archivos a su version previa (2 nuevos + 1 modificado).
El flujo vuelve a correr sin la capa 3 sin otros side-effects.
