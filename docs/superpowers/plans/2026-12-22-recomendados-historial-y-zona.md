# Historial y zona por separado: plan

**Spec:** `docs/superpowers/specs/2026-12-22-recomendados-historial-y-zona-design.md`

**Formato:** `Pedido = { cardCode, ..., clienteNuevo, tope, total, historial: Parte|null, zona: Parte|null }`,
`Parte = { total, lineas, suplentes }`. Guardada suma `recId`, `texto`, `textoOrigen`,
`textoHuella` y `enviado`. `recId` termina en `-historial` o `-zona`.

- [x] 1. Cálculo (`recomendados-core.js`): dos partes sin descarte por mínimo.
- [x] 2. Corrida nocturna: guardado por parte, textos por parte, `tipo` en el
      historial y carga que permite columnas nuevas (`functions/index.js`).
- [x] 3. Consulta y envío: `tipo` obligatorio, control de duplicados por parte.
- [x] 4. Pantalla: dos botones por cliente, motivo si está gris, aviso de pedido chico.
- [x] 5. Vista previa en navegador (`pantalla.mjs`) y ensayo de solo lectura (`ensayo.mjs`).
- [x] 6. Versión, suites completas y PR. Frenar antes de fusionar y desplegar.

**Casos a cuidar:** repetir la corrida después de enviar; documentos con el
formato anterior; tipo desconocido; enviar los dos a la vez; pedido de un artículo.
