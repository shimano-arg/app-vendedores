# Pedidos recomendados: historial y zona por separado

## Para qué

Hoy cada cliente tiene un solo pedido que mezcla lo que ya compró con lo que
llevan otras casas de la zona. Se separa en dos para que quien vende sepa si
ofrece una reposición o algo nuevo.

## Decidido

- **Historial:** solo artículos que el cliente ya compró y le toca reponer.
- **Zona:** solo artículos que no compró y llevan al menos 2 casas de la zona.
  Un artículo nunca está en los dos.
- **Mínimo:** el que no llega a $1.000.000 o a 3 artículos se muestra con un
  aviso y se puede enviar.
- **Tope:** el actual (1 a 5 millones según la compra habitual), para cada pedido.
- **Envío:** cada uno por separado. El segundo se suma a la orden en espera.
- **Pantalla:** en la lista, dos botones por cliente con monto y artículos. El
  que no se puede abrir queda gris con el motivo: "Nunca compró", "Nada para
  reponer hoy" o "Nada nuevo en la zona". Sin ninguno de los dos, el cliente no
  aparece. El enviado muestra el número de orden.

## Qué no cambia

Elección de vecinos, puntajes, stock libre, temporadas, quién ve la sección y la
revisión de stock y precio al abrir y al enviar. No reserva stock ni escribe en SAP.

## Formas consideradas

1. **Calcular los dos cada noche (elegida).** Abre rápido y cada pedido sale completo.
2. Partir el pedido actual. Más chico, pero los dos tipos compiten por el mismo tope.
3. Calcular al tocar. Más lento, y la lista no podría mostrar montos.

## Cómo

- **Cálculo:** por cliente, dos listas independientes que pasan cada una por el
  armado actual, sin descartar por mínimo. "Nunca compró" es no tener compras
  netas en las ventas cargadas.
- **Guardado:** sigue un documento por cliente, con `historial` y `zona`. Cada
  uno tiene líneas, suplentes, total, texto, identificador propio y su envío.
- **Consulta y envío:** `detalle` y `enviar` reciben el tipo y rechazan otro
  valor. Cada tipo tiene su propio control contra envíos duplicados. El evento
  guarda el tipo para poder comparar después.
- **Textos:** cada pedido tiene una sola línea, con los controles actuales.
- **Aviso:** distingue "no llega al mínimo" de "bajó el stock desde la mañana".
- **Historial en BigQuery:** una fila por pedido y una columna nueva, `tipo`. La
  carga tiene que permitir agregar columnas; si no, fallaría la primera noche.
  Las filas anteriores quedan con `tipo` vacío.
- **Medición:** sigue sumando los dos tipos; los envíos anteriores se cuentan igual.

## Publicación

Los documentos con el formato anterior no se muestran hasta recalcular. Orden:
fusionar, desplegar las dos funciones y correr el cálculo una vez a mano. Entre
la fusión y el cálculo la sección puede verse vacía o con error unos minutos.

## Límites

- Quien compró antes de la primera venta cargada y no volvió figura como "Nunca
  compró", y Zona puede ofrecerle algo que ya tuvo.
- Enviando los dos, la orden puede llegar al doble del tope.

## Pruebas

- Los dos pedidos no comparten artículos y cada uno respeta su tope.
- Pedido chico: se arma, avisa y se envía.
- Cliente sin compras, con compras y nada para reponer, y sin nada en la zona.
- Enviar los dos: una sola orden, sin duplicar aunque se toque dos veces.
- Repetir la corrida en el día conserva qué se envió de cada tipo.
- Formato anterior: no rompe la lista ni la medición.
- Ensayo de solo lectura con datos reales antes de publicar: cuántos clientes
  quedan con cada opción y con pedidos chicos. El resultado no se versiona.
