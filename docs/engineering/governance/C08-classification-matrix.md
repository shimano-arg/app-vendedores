# C08 — Matriz de clasificacion de confidencialidad

F1.3 del Sistema Operativo Claude Code. Define como clasificar cada artefacto nuevo (codigo, documentos, datos) antes de versionarlo o publicarlo.

## 1. Matriz de clases

| Clase | Descripcion | Ejemplos | Tratamiento | Versionado |
|---|---|---|---|---|
| **PUBLICO** | Puede exponerse sin autenticacion. | Configuracion SDK Firebase publica, `index.html`, assets, imagenes no sensibles. | OK publicar; validar que no incluya detalles internos (rutas, correos, zonas). | OK |
| **INTERNO** | Informacion tecnica/operativa no publica. | Arquitectura, docs engineering, reglas de negocio documentadas, ADRs, planes. | Repositorio privado. | OK (privado) |
| **CONFIDENCIAL** | Datos comerciales, personales u operativos. | Listas de clientes, precios, descuentos, stock, pedidos, zonas. | No publicar; acceso restringido; redactar en logs. | NO versionar data cruda |
| **SECRETO** | Credenciales, tokens, keys privadas. | API keys, service accounts, OAuth secrets, SAP creds, tokens personales. | Secret Manager; rotacion individual con autorizacion. | **NUNCA** versionar |
| **HISTORICO** | Archivos antiguos conservados como evidencia. | Auditorias cerradas, informes entregables. | Retencion segun politica; acceso restringido. | Depende |
| **DEPENDENCIA** | Archivo consumido por otro sistema externo. | `stock.json`, `geo.json`, feeds publicados a consumers externos. | NO eliminar sin trazar consumidores; migrar antes de retirar. | OK (si publico validado C08) |

## 2. Procedimiento al crear un archivo nuevo

1. Clasificar antes del primer commit.
2. Si es **PUBLICO**, validar que no contiene campos INTERNO/CONFIDENCIAL/SECRETO (grep de correos, IDs, tokens).
3. Si es **CONFIDENCIAL** o **SECRETO**, validar que NO se versiona (`.gitignore` activo).
4. Si es **DEPENDENCIA**, inventariar consumidores + registrar en `docs/engineering/architecture/external-consumers.md`.
5. Si cambia la clasificacion, requerir ADR dedicado antes del cambio.

## 3. Automatizacion

- Hoy la clasificacion es manual con apoyo del hook PostToolUse (log estructurado de writes).
- Futuro (F1.5+): hook PreToolUse que bloquee writes a paths bajo `secrets/`, `credentials/` o patrones sensibles sin autorizacion explicita.
- CI puede ejecutar grep de patrones comunes (API keys, service account JSON) antes del merge; fuera de scope F1.3.

## 4. Casos tipicos

| Escenario | Clasificacion | Accion |
|---|---|---|
| Documento de disenio nuevo bajo `docs/` | INTERNO | OK versionar en repo privado. |
| Secret Manager JSON descargado para debug | SECRETO | NO commit; eliminar tras uso; rotar si se filtro. |
| Snapshot de stock en `data/` | CONFIDENCIAL | NO commit en data cruda; publicar derivado agregado si hace falta. |
| `geo.json` con dept/prov | PUBLICO/DEPENDENCIA | OK si no incluye clientes; inventariar consumidores. |
| Lista de correos del equipo | INTERNO | OK en repo privado; nunca exponer en public artifacts. |

## 5. Rollback

Toda la gobernanza vive bajo paths versionados (`docs/engineering/governance/`, `.claude/schemas/`, `scripts/governance/`). Revertir el commit elimina F1.3 sin tocar codigo funcional ni datos.
