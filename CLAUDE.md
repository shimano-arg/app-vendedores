# Instrucciones de trabajo

Este archivo contiene reglas seguras y durables para colaborar en el
repositorio. No es un lugar para guardar estado operativo, incidentes, datos
de personas, identificadores de infraestructura ni instrucciones de acceso.

## Alcance

- Trabajá solo sobre el cambio solicitado y preservá modificaciones ajenas.
- Inspeccioná el estado de Git antes de editar; usá una rama o worktree aislado
  para cambios de alcance independiente.
- Preferí cambios pequeños, revisables y con pruebas proporcionales al riesgo.

## Seguridad y privacidad

- Nunca imprimas, copies ni agregues secretos, tokens, claves privadas,
  certificados privados, archivos de entorno o credenciales.
- No uses datos reales de clientes, pedidos o empleados en fixtures, pruebas,
  documentación, logs o commits.
- No documentes correos personales, rutas locales, nombres de cuentas,
  endpoints internos, identificadores de proyectos ni procedimientos de acceso.
- No ejecutes operaciones contra producción ni cambies permisos, secretos o
  despliegues sin una autorización explícita en la tarea actual.
- Si aparece material sensible ya versionado, detené su difusión, avisá por un
  canal restringido y seguí el procedimiento de rotación o revocación aplicable.

## Calidad

- Leé las instrucciones locales del paquete antes de modificarlo.
- Validá formato, tipos y pruebas relevantes sin ensanchar el cambio.
- No declares una corrección como verificada si la evidencia no la cubre.
- Mantené la documentación pública o compartida en un nivel conceptual; los
  runbooks operativos viven fuera del repositorio.

## 69. DEUDA técnica — reemplazar monkey-patch firestore-sanitize por función única de escritura

El reemplazo planificado vive en src/pure/safe-write.js y expone
safeWriteWaitlist y safeWritePedido. Hasta completar ese refactor, el baseline
máximo es de 19 call-sites directos. No agregues nuevos writes directos fuera
del helper sin una revisión técnica.

## 70. Errores de write client-side se loguean a operations_log

Los fallos de escritura se registran como type: 'client_write_failed' con los
campos mínimos userUid, collection y documentId. El registro debe ser
fire-and-forget: nunca debe bloquear el flujo de la interfaz ni almacenar
contenido de clientes, credenciales o detalles sensibles.

## BigQuery: reglas aprendidas (etapa 0 de normalización)

- Vistas sobre el historial de cambios de Firestore: elegir la última versión de cada documento entre todas las operaciones y recién después descartar las que son borrado. Filtrar el borrado antes revive la versión anterior.
- Antes de cambiar una vista, partir de su definición de producción (no del archivo del repo, que puede estar atrasado) y guardar un respaldo que la vuelva a crear con un comando.
- Un control que reutiliza la lógica de la vista no prueba nada: comparar contra una fuente independiente (por ejemplo, la vista `_latest` de la extensión).
- Para saber quién lee una vista, buscar el nombre con o sin comillas invertidas en cada parte y también en las vistas que dependen de ella; solo se ven los trabajos facturados en el mismo proyecto.
- Comparar cliente por cliente las vistas de abajo antes y después, y simular el cambio sin aplicarlo cuando se pueda.
- Al pasar SQL generado por Python a la CLI de BigQuery en Windows, forzar UTF-8; si no, falla con caracteres acentuados.
- Antes de cambiar una vista, buscar en el repo todos los scripts que la vuelven a crear (`CREATE ... VIEW` con su nombre): si quedan con la versión vieja, un nuevo despliegue deshace el arreglo. Actualizarlos o dejarlo anotado.
- `x NOT IN (..., NULL)` nunca es verdadero; usar `IS NOT NULL AND x NOT IN (...)`, y `NOT EXISTS` cuando la lista sale de una consulta.
- Al editar SQL desde un script, conservar el fin de línea del archivo original (hay respaldos con CRLF).
- Un test estático tiene que fallar contra el SQL viejo antes de darlo por bueno; ojo con regex que se cortan en un `)` dentro de un texto entre comillas.
- Si el control da diferencias, buscar la causa antes de aceptarlas o relajarlo (por ejemplo, excepciones de vendedor con fecha que ya vencieron).
- No cambiar de rama en un worktree mientras un revisor lee sus archivos; usar commits fijos para la revisión.
