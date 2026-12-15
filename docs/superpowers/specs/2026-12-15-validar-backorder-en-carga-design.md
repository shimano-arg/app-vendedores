# Validar backorder al cargar un pedido

Fecha: 15/12/2026. Estado: aprobado por el propietario el 15/12/2026.
Boceto: `2026-12-15-validar-backorder-boceto.html`.
Aplicación: la que está en uso (Legacy). No incluye Modern.

## Para qué

El backorder se infla porque un cliente vuelve a pedir lo que ya tiene pendiente y
las unidades se suman sin que nadie lo decida. Se quiere que el backorder muestre
demanda real: quien carga el pedido ve lo que el cliente ya tiene y define cuánto queda.

Hoy no hay ningún control efectivo. La "fila roja" de la Tarea L (v1457) compara contra
`backorderLines`, que está siempre vacía desde la v700, cuando el backorder pasó a
`pedidos.lines`. Nunca se muestra.

## Ejemplo de referencia

CLIENTE DE EJEMPLO tiene 45 unidades de un SKU en backorder: 30 de un pedido de
septiembre y 15 de uno de noviembre. Carga 10 más. La pantalla muestra
"Ya tiene 45, pide ahora 10, quedaría 55". El vendedor escribe 20 y guarda. El
backorder queda en 20, todas en el pedido de septiembre, y las 10 nuevas no se cargan.

## Decidido por el propietario

1. El backorder cambia **en el momento de guardar**, no al pasar a Pendientes. Lo que se va a
   entregar baja al confirmarse la entrega (ver Reglas).
2. Si hay stock, la fila lo avisa y pide dos números: **entregar ahora** y **dejar en backorder**.
3. Decide **cada vendedor sobre sus clientes**, para subir o bajar, con registro.
4. Al bajar, se descuenta **del pedido más nuevo primero**, para conservar la antigüedad del cliente.
5. Los demás SKUs en backorder del cliente **se ven y se pueden bajar o sacar** en la misma pantalla.
6. **No se puede guardar sin decidir** cada repetido. Hay un botón para desestimar todas las nuevas.
7. Aplica a **todas las cargas**: lista de espera a mano, por Excel, pedidos directos y el botón
   "Generar Backorder".
8. El guardado es **en el servidor, todo en una operación** (enfoque A).
9. La pantalla es la del boceto aprobado el 15/12/2026.

## Enfoques considerados

| Enfoque | A favor | En contra |
|---|---|---|
| **A. Servidor, una sola operación (elegido)** | Todo o nada; permisos y reglas en un solo lugar; vale para todas las cargas | Más trabajo; hay que publicar pantalla y función |
| B. Desde el navegador | Menos para construir | Puede quedar a medias; dos personas a la vez se pisan; agrega escrituras directas, que el repositorio no permite |
| C. Tope por cliente y SKU | No toca pedidos viejos | Dos números distintos para lo mismo; obliga a cambiar Backorder, Reparto, Excel y reportes |

## La pantalla

Se abre al guardar una carga, antes de escribir nada, solo si hay al menos un SKU repetido.

- **Título:** "{Cliente} ya tiene productos en backorder".
- **Repetidos**, una tarjeta por SKU: ya tiene, pide ahora, quedaría, campo "Dejar en
  backorder", botones "Desestimar nuevas (quedan X)" y "Sumar (quedan Z)", y una línea que
  explica el resultado y de qué pedidos se sacan las unidades. Estado "Falta decidir" o "Decidido".
- **Con stock libre:** aparece además "Entregar ahora". Al completarlo, "Dejar en backorder"
  se propone solo como lo que ya tenía menos lo que se entrega, y se puede corregir.
- **Misma cantidad que la anterior:** aviso de que puede ser el mismo pedido cargado dos veces.
- **Otros productos en backorder:** lista plegada con cantidad, fecha, campo para bajar y botón "Sacar".
- **Pie:** total de backorder del cliente antes y después, "Volver al pedido" (no guarda nada)
  y "Guardar", deshabilitado mientras falte decidir: "Faltan N por decidir".
- Celular y escritorio, con los estilos compartidos existentes. Textos en un solo archivo.

## Reglas

Para un cliente y un SKU:

- **X, ya tiene** = unidades abiertas en backorder (`state='BO'`, `qtyOpen>0`) en pedidos abiertos
  del cliente, de cualquier vendedor, más las unidades del mismo SKU que ya esperan en su
  orden abierta de lista de espera. La tarjeta muestra el desglose cuando hay de las dos.
- **Y, pide ahora** = unidades de la carga, sumando renglones repetidos.
- **E, entregar ahora**: entero, entre 0 y el menor entre stock libre y X+Y. Sin stock, siempre 0.
- **Q, dejar en backorder**: entero, entre 0 y X+Y−E.

Las unidades ya asignadas al cliente, físicas o en tránsito, no son backorder: no entran en X, no
se tocan y la tarjeta las muestra aparte, solo como información.

Las dos cantidades que se eligen son exactas:

- **N, demanda nueva** = lo que Q+E supera a X; si no lo supera, 0.
- **Al guardar**, el backorder viejo baja a Q+E solo si tenía más. Se sacan primero las unidades que
  esperan en la orden abierta y después las de los pedidos, del más nuevo al más viejo.
- **La orden** lleva E unidades a entregar y, si N supera a E, la diferencia a backorder.
- **Al confirmar**, se entregan como máximo E, aunque haya más stock libre. La entrega cubre primero
  la demanda nueva; lo que reste descuenta del backorder viejo: E−N, o 0 si N es mayor.
- Si al confirmar hay menos stock que E, se entrega lo que haya. Lo no entregado sigue en backorder.

| X | Y | E | Q | Backorder al guardar | Después de entregar |
|---|---|---|---|---|---|
| 45 | 10 | 0 | 20 | 20 | 20 |
| 45 | 10 | 10 | 35 | 45 | 35 |
| 45 | 10 | 5 | 50 | 45 | 50 |
| 45 | 10 | 10 | 45 | 45 | 45 |

Así, lo que se va a entregar sigue figurando como pendiente hasta que se entrega. Si la orden en
espera se borra o se vence, la demanda anterior no se pierde: solo se pierde lo nuevo, como hoy.

- Si no queda ninguna unidad para cargar en todo el pedido, no se crea la orden: se guarda el
  ajuste y se avisa "No quedó nada nuevo para cargar. El backorder se actualizó".
- Una línea que baja a cero se cierra como cancelada con motivo "ajuste de backorder en carga".
  Nunca se borra. Una baja parcial conserva la línea y suma a lo cancelado.

### No descontar de más

Hoy, al confirmar, el servidor descuenta del backorder todo lo confirmado del mismo SKU (regla §J).
En las líneas con decisión, ese descuento es exactamente E−N, o 0. Sin decisión, §J no cambia.

La decisión vale para la cantidad con la que se tomó. Si después se edita la cantidad, se agrega o
se saca ese SKU en la orden en espera, la marca deja de valer y se vuelve a preguntar al pasar a
Pendientes. No hace falta cambiar cómo se editan hoy esas órdenes.

### Cuándo no se pregunta

- SKU que el cliente no tiene en backorder ni en espera.
- Unidades que vienen de Stock Asignado: no son un pedido nuevo.
- Orden en espera que ya pasó por la pantalla: al pasar a Pendientes no se vuelve a preguntar
  por los SKUs marcados.
- En "Generar Backorder" se pregunta igual, pero sin "Entregar ahora": ese botón no entrega.
- Cliente sin código de SAP: no hay contra qué comparar. Sigue como hoy.
- Al devolver un pedido a lista de espera, las líneas de ese mismo pedido no cuentan como "ya tiene".

Las órdenes en espera anteriores a esta versión no tienen marca: se preguntan al pasar a Pendientes.

## Servidor

Dos operaciones, con la lógica de cálculo en un módulo puro compartido con el cliente y su
prueba de sincronía, como el resto del repositorio:

1. **Consultar:** recibe cliente y renglones; devuelve X con desglose, Y, stock libre y los
   otros SKUs en backorder. Lee solo los pedidos de ese cliente. Es la fuente de la pantalla: el
   navegador de un vendedor puede no ver pedidos del cliente cargados por otro.
2. **Guardar:** recibe el pedido, las decisiones, lo que se mostró en pantalla y un identificador de
   envío. En una transacción relee todo, valida, ajusta el backorder, crea o unifica la orden en
   espera y deja el registro. Para pedidos directos, la misma validación corre dentro de la
   confirmación existente.

- **Cambió mientras decidía:** si X ya no coincide con lo mostrado o el stock no alcanza para E, no guarda nada y la
  pantalla se actualiza con los números nuevos, conservando las decisiones de los SKUs que no cambiaron.
- **Doble toque o reintento:** el mismo identificador devuelve el mismo resultado, sin repetir el ajuste.
- **Falta una decisión:** rechaza y lista los SKUs.
- **Sin conexión:** no guarda; la carga no se pierde y se puede reintentar.

### Permisos

- Vendedor: clientes asignados a él, aunque el pedido viejo lo haya cargado otra persona.
- Interno: clientes propios o de su vendedor pareja, con las reglas de alcance vigentes.
- Admin y gerente: todos. Los demás roles no pueden guardar.
- Quien hoy puede cargar un pedido lo sigue pudiendo hacer. Si el cliente no es suyo o no tiene
  vendedor asignado, en los repetidos solo puede sumar o desestimar lo nuevo: no puede bajar lo que
  ya estaba ni tocar los otros SKUs.
- El perfil restringido que hoy ve Backorder en solo lectura tiene ese mismo límite: suma o
  desestima lo nuevo. Para bajar lo anterior interviene un admin. Decidido por el propietario.

### Registro

Cada SKU cambiado deja: quién, cuándo, cliente, SKU, X, Y, E, Q, unidades sacadas de cada pedido y
orden que lo originó. Lo escribe solo el servidor, en el registro de operaciones existente, y cada
pedido modificado guarda su propio detalle. Se consulta desde el panel de auditoría actual.

## Publicación

Un interruptor de configuración con tres posiciones, sin volver a publicar:

1. **Apagado:** como hoy.
2. **Pantalla activa, sin exigir:** la pantalla aparece; si llega una carga sin decisión desde una
   versión vieja de la app, se acepta y se registra.
3. **Exigir:** el servidor rechaza cargas con repetidos sin decidir y pide actualizar la app.

Se prueba primero fuera de producción. Cada cambio de posición y cada publicación en producción
requieren autorización expresa del propietario.

## Fuera de alcance

- Limpiar de una vez el backorder inflado histórico. Se depura cliente por cliente al cargar.
- App Modern.
- El posible descuento de más al confirmar unidades que venían de Stock Asignado (§J). Se verifica y,
  si es real, se corrige antes y en un cambio separado, por decisión del propietario.
- Aprobaciones de un admin, topes por cliente y avisos por correo.
- Cambiar cómo se reparte el stock que entra.
- El ajuste de a una unidad que el vendedor ya tiene en Backorder del celular: sigue igual.
- El cartel de "Excel idéntico", que sigue igual y aparece antes.

La fila roja de la Tarea L se reemplaza por esta pantalla.

## No puede pasar

- Que se pierda un pedido real sin que alguien lo haya elegido.
- Que el backorder baje y el pedido no se guarde, o al revés.
- Que se descuente dos veces la misma entrega.
- Que un vendedor modifique clientes ajenos.
- Que los envíos a SAP cambien: el backorder nunca viaja a SAP.

## Pruebas mínimas

- Cálculo: ejemplo 45+10 con 20, 45, 55 y 0; las cuatro filas de la tabla; renglones repetidos.
- Orden en espera borrada, vencida o editada después de decidir.
- Orden de descuento: más nuevo primero, con varios pedidos y con orden en espera abierta.
- Entregar 10 y dejar 35: después de confirmar sigue en 35.
- Dos personas guardando a la vez; doble toque; cambio de stock mientras decide.
- Permisos por rol, incluido un cliente que cambió de vendedor.
- Las cinco entradas a lista de espera, el pedido directo y "Generar Backorder", en celular y escritorio.
- Datos sintéticos en todos los casos.

## Queda a criterio de quien construye

Nombres de funciones, archivos y campos; forma de la marca de decisión; textos de error;
división del trabajo en entregas, siempre que el descuento doble quede resuelto antes de activar la pantalla.
