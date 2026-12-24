---
name: apple-design
description: Usar al crear, rediseñar o revisar la interfaz de una app web con estilo Apple (iOS/macOS). Trae paleta, tipografía, espacios, componentes listos para copiar, movimiento, accesibilidad, método para migrar apps viejas y lista de control. Se activa con "estilo Apple", "que parezca iPhone", "rediseñar pantalla", "modernizar la interfaz" o "unificar el diseño".
---

# Estilo Apple para apps web

Guía práctica para que cualquier app se vea y se sienta como iOS o macOS, con el color de tu marca.

**Cómo usarla**

- **Como skill de Claude Code:** creá la carpeta `.claude/skills/apple-design/` en el proyecto y copiá este archivo adentro con el nombre `SKILL.md`.
- **Como documento:** copiá el bloque de la [sección 3](#3-hoja-base-lista-para-copiar) a un archivo `apple.css` y seguí el resto.

El color de marca de los ejemplos es el celeste Shimano. Para otro proyecto, cambiá solo las variables `--accent-*`.

---

## Índice

1. [Los 8 principios](#1-los-8-principios)
2. [Decisiones rápidas](#2-decisiones-rápidas)
3. [Hoja base lista para copiar](#3-hoja-base-lista-para-copiar)
4. [Color](#4-color)
5. [Tipografía](#5-tipografía)
6. [Espacio, esquinas y sombras](#6-espacio-esquinas-y-sombras)
7. [Componentes](#7-componentes)
8. [Movimiento](#8-movimiento)
9. [Materiales: el vidrio esmerilado](#9-materiales-el-vidrio-esmerilado)
10. [Celular](#10-celular)
11. [Accesibilidad](#11-accesibilidad)
12. [Textos de la interfaz](#12-textos-de-la-interfaz)
13. [Modo oscuro](#13-modo-oscuro)
14. [Cómo migrar una app existente](#14-cómo-migrar-una-app-existente)
15. [Errores comunes](#15-errores-comunes)
16. [Lista de control](#16-lista-de-control)
17. [Tipografía corporativa Shimano](#17-tipografía-corporativa-shimano)

---

## 1. Los 8 principios

1. **El contenido manda.** La interfaz se corre a un costado. Si un adorno no ayuda a entender o a actuar, se saca.
2. **Una acción principal por pantalla.** Un solo botón lleno de color. El resto va en tinte o en gris.
3. **El color significa algo.** Celeste es acción, verde es listo, naranja es atención, rojo es error o borrar. Nunca decora.
4. **La jerarquía sale del tamaño, el peso y el espacio,** no de recuadros, líneas ni MAYÚSCULAS.
5. **Todo responde al tacto.** Cada cosa que se toca reacciona al instante.
6. **El movimiento explica.** Muestra de dónde viene y adónde va cada cosa. Si no explica nada, sobra.
7. **Lo mismo se ve igual en todos lados.** Un botón de guardar no cambia de color según la pantalla.
8. **Accesible desde el principio.** Se lee, se toca y se usa con teclado sin esfuerzo.

---

## 2. Decisiones rápidas

| Necesito… | Uso |
|---|---|
| La acción más importante | Botón lleno (`.btn-primary`) |
| Una acción secundaria | Botón en tinte (`.btn-tinted`) |
| Cancelar o cerrar | Botón gris (`.btn-gray`) |
| Borrar | Botón rojo (`.btn-danger`), siempre con confirmación |
| Cambiar entre 2 a 5 vistas | Control segmentado |
| Elegir 1 entre muchas opciones | Lista desplegable |
| Prender o apagar algo | Interruptor |
| Mostrar un estado | Etiqueta con tinte |
| Agrupar datos relacionados | Tarjeta blanca sobre fondo gris |
| Una tarea corta que interrumpe | Ventana o, en el celular, hoja inferior |
| Avisar que algo salió bien | Aviso flotante breve |
| Avisar un error de un campo | Texto rojo debajo del campo |
| Confirmar algo irreversible | Ventana de alerta con el verbo exacto |

---

## 3. Hoja base lista para copiar

Todos los pares de texto y fondo de este bloque cumplen 4,5 a 1 de contraste.

```css
/* apple.css */
:root {
  /* Marca: cambiar solo esto en otro proyecto */
  --accent: #49a2da;                        /* detalles: bordes, halos, barras */
  --accent-fill: #2d7cae;                   /* fondo de botón con texto blanco */
  --accent-fill-hover: #24678f;
  --accent-text: #24607f;                   /* texto sobre tinte o blanco */
  --accent-tint: rgba(73, 162, 218, 0.14);
  --accent-ring: rgba(73, 162, 218, 0.3);

  /* Superficies */
  --bg: #f5f5f7;
  --surface: #ffffff;
  --fill: rgba(120, 120, 128, 0.12);        /* botón gris, segmentado */
  --line: #e5e5ea;                          /* separadores */
  --line-strong: #d2d2d7;                   /* borde de campos */

  /* Texto */
  --text: #1d1d1f;
  --text-2: #48484d;
  --text-3: #6e6e73;                        /* el gris más claro permitido */

  /* Estados: relleno con texto blanco, texto, tinte y punto */
  --green-fill: #1f8239;  --green-text: #1a6e2e;  --green-tint: #e6f7ea;  --green: #34c759;
  --orange-text: #8a4f00; --orange-tint: #fff4e0; --orange: #ff9500;
  --red-fill: #d92e26;    --red-text: #b3221b;    --red-tint: #ffecea;    --red: #ff3b30;

  /* Forma */
  --r-s: 10px;  --r-m: 14px;  --r-l: 16px;  --r-xl: 20px;  --r-pill: 999px;
  --shadow-1: 0 1px 2px rgba(0, 0, 0, 0.04);
  --shadow-2: 0 4px 12px rgba(0, 0, 0, 0.08);
  --shadow-3: 0 24px 48px rgba(0, 0, 0, 0.18), 0 4px 12px rgba(0, 0, 0, 0.08);

  /* Movimiento */
  --ease: cubic-bezier(0.32, 0.72, 0, 1);

  --font-app: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
}

*, *::before, *::after { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font: 400 16px/1.45 var(--font-app);
  letter-spacing: -0.01em;
  -webkit-font-smoothing: antialiased;
  -webkit-text-size-adjust: 100%;
}
h1, h2, h3, p { margin: 0; }
button, input, select, textarea { font: inherit; letter-spacing: inherit; color: inherit; }
:focus-visible { outline: 3px solid var(--accent-fill); outline-offset: 2px; }

/* Tipografía */
.t-large   { font-size: 34px; font-weight: 700; line-height: 1.12; letter-spacing: -0.026em; }
.t-title   { font-size: 22px; font-weight: 700; line-height: 1.2;  letter-spacing: -0.022em; }
.t-head    { font-size: 17px; font-weight: 600; line-height: 1.3;  letter-spacing: -0.015em; }
.t-body    { font-size: 16px; }
.t-sub     { font-size: 14px; color: var(--text-2); }
.t-caption { font-size: 12px; color: var(--text-3); letter-spacing: 0; }
.num       { font-variant-numeric: tabular-nums; }

/* Botones */
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  min-height: 44px; padding: 10px 20px;
  border: 0; border-radius: var(--r-pill);
  font-size: 15px; font-weight: 600;
  cursor: pointer; user-select: none;
  -webkit-tap-highlight-color: transparent;
  transition: background 150ms ease-out, transform 100ms ease-out;
}
.btn:active:not(:disabled) { transform: scale(0.97); }
.btn:disabled { background: var(--line); color: var(--text-2); cursor: not-allowed; }
.btn-primary { background: var(--accent-fill); color: #fff; }
.btn-primary:hover:not(:disabled) { background: var(--accent-fill-hover); }
.btn-tinted  { background: var(--accent-tint); color: var(--accent-text); }
.btn-gray    { background: var(--fill); color: var(--text); }
.btn-success { background: var(--green-fill); color: #fff; }
.btn-danger  { background: var(--red-fill); color: #fff; }
.btn-block   { width: 100%; }

/* Campos */
.field { display: grid; gap: 6px; }
.field > label { font-size: 13px; font-weight: 600; color: var(--text-2); }
.input {
  width: 100%; min-height: 44px; padding: 10px 14px;
  background: var(--surface);
  border: 1px solid var(--line-strong); border-radius: var(--r-s);
  font-size: 16px;                      /* menos de 16 hace zoom en iPhone */
  transition: border-color 150ms ease-out, box-shadow 150ms ease-out;
}
.input::placeholder { color: var(--text-3); opacity: 1; }
.input:focus { outline: 0; border-color: var(--accent-fill); box-shadow: 0 0 0 4px var(--accent-ring); }
.input[aria-invalid='true'] { border-color: var(--red-fill); }
.field-error { font-size: 13px; color: var(--red-text); }

/* Tarjetas y listas */
.card { background: var(--surface); border-radius: var(--r-m); padding: 16px; box-shadow: var(--shadow-1); }
.list { background: var(--surface); border-radius: var(--r-m); overflow: hidden; list-style: none; margin: 0; padding: 0; }
.list > li { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 11px 16px; }
.list > li + li { border-top: 1px solid var(--line); }
.list .end { margin-left: auto; color: var(--text-3); }

/* Etiquetas de estado */
.tag { display: inline-block; padding: 3px 10px; border-radius: var(--r-pill); font-size: 12px; font-weight: 600; letter-spacing: 0; }
.tag-ok   { background: var(--green-tint);  color: var(--green-text); }
.tag-warn { background: var(--orange-tint); color: var(--orange-text); }
.tag-err  { background: var(--red-tint);    color: var(--red-text); }
.tag-info { background: var(--accent-tint); color: var(--accent-text); }

/* Control segmentado */
.segmented { display: flex; gap: 2px; padding: 3px; background: var(--fill); border-radius: 12px; }
.segmented > button {
  flex: 1; min-height: 36px; padding: 6px 12px;
  border: 0; border-radius: 9px; background: transparent;
  font-size: 13px; font-weight: 600; color: var(--text-2); cursor: pointer;
  transition: background 200ms var(--ease);
}
.segmented > [aria-selected='true'] { background: var(--surface); color: var(--text); box-shadow: 0 1px 3px rgba(0, 0, 0, 0.14); }

/* Interruptor */
.switch { appearance: none; flex: none; width: 51px; height: 31px; margin: 0; border-radius: var(--r-pill); background: #8e8e93; position: relative; cursor: pointer; transition: background 200ms var(--ease); }
.switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 27px; height: 27px; border-radius: 50%; background: #fff; box-shadow: 0 2px 6px rgba(0, 0, 0, 0.2); transition: transform 200ms var(--ease); }
.switch:checked { background: var(--green-fill); }
.switch:checked::after { transform: translateX(20px); }

/* Tabla */
.table-wrap { overflow-x: auto; background: var(--surface); border-radius: var(--r-m); box-shadow: var(--shadow-1); }
.table { width: 100%; border-collapse: collapse; font-size: 14px; }
.table th { position: sticky; top: 0; padding: 10px 16px; background: var(--bg); color: var(--text-3); font-size: 12px; font-weight: 600; text-align: left; white-space: nowrap; }
.table td { padding: 12px 16px; border-top: 1px solid var(--line); }
.table tbody tr:hover { background: rgba(0, 0, 0, 0.02); }
.table .n { text-align: right; font-variant-numeric: tabular-nums; }

/* Ventana (usar <dialog>) */
.dialog { width: min(480px, calc(100vw - 32px)); max-height: calc(100dvh - 48px); padding: 0; border: 0; border-radius: var(--r-l); background: var(--surface); color: var(--text); box-shadow: var(--shadow-3); }
.dialog::backdrop { background: rgba(0, 0, 0, 0.35); -webkit-backdrop-filter: blur(20px) saturate(180%); backdrop-filter: blur(20px) saturate(180%); }
.dialog[open] { animation: dialog-in 400ms var(--ease); }
.dialog > header { display: flex; align-items: flex-start; gap: 16px; padding: 20px 24px 12px; }
.dialog > .body { padding: 8px 24px 20px; display: grid; gap: 16px; }
.dialog > footer { display: flex; justify-content: flex-end; gap: 10px; padding: 16px 24px 20px; }
@keyframes dialog-in { from { opacity: 0; transform: translateY(30px) scale(0.94); } }

/* Aviso flotante */
.toast { position: fixed; left: 50%; bottom: calc(24px + env(safe-area-inset-bottom)); transform: translateX(-50%); padding: 12px 20px; border-radius: var(--r-pill); background: rgba(29, 29, 31, 0.92); color: #fff; font-size: 14px; font-weight: 500; box-shadow: var(--shadow-2); }

/* Barra inferior del celular */
.tabbar { position: fixed; inset: auto 0 0; display: flex; padding: 6px 8px calc(6px + env(safe-area-inset-bottom)); background: rgba(255, 255, 255, 0.88); -webkit-backdrop-filter: blur(20px) saturate(180%); backdrop-filter: blur(20px) saturate(180%); box-shadow: 0 -0.5px 0 rgba(0, 0, 0, 0.2); }
.tabbar > a { flex: 1; display: grid; justify-items: center; gap: 2px; min-height: 48px; align-content: center; font-size: 11px; font-weight: 500; color: var(--text-3); text-decoration: none; }
.tabbar > [aria-current='page'] { color: var(--accent-fill); }

@media (max-width: 600px) {
  .dialog { width: 100%; max-width: none; margin: auto 0 0; border-radius: var(--r-xl) var(--r-xl) 0 0; }
  .dialog > footer { flex-direction: column-reverse; padding-bottom: calc(20px + env(safe-area-inset-bottom)); }
  .dialog > footer .btn { width: 100%; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 1ms !important; transition-duration: 1ms !important; }
  .btn:active { transform: none !important; }
}
@media (prefers-reduced-transparency: reduce) {
  .tabbar { background: var(--surface); -webkit-backdrop-filter: none; backdrop-filter: none; }
  .dialog::backdrop { -webkit-backdrop-filter: none; backdrop-filter: none; }
}
```

---

## 4. Color

### Reparto

- **90 %** blanco y grises.
- **8 %** texto oscuro.
- **2 %** color de marca.

Si entrecerrás los ojos y ves más de un bloque de color fuerte, sobra uno.

### Dos tonos de marca, no uno

El celeste de marca (`#49A2DA`) es lindo, pero **no sirve de fondo para texto blanco**: da 2,8 a 1. Por eso hay dos:

| Variable | Valor | Para qué |
|---|---|---|
| `--accent` | `#49A2DA` | Halos, barras de progreso, gráficos, íconos grandes |
| `--accent-fill` | `#2D7CAE` | Botones con texto blanco, enlaces, pestaña activa |
| `--accent-text` | `#24607F` | Texto sobre tinte |
| `--accent-tint` | celeste al 14 % | Fondo de botones secundarios y etiquetas |

**Para otra marca:** tomá el color principal y oscurecelo hasta que el blanco dé 4,5 a 1 o más. Ese es el `fill`. Con un amarillo o un lima, usá texto oscuro en lugar de blanco.

### Colores de estado

Los colores vivos de Apple (`#34C759`, `#FF9500`, `#FF3B30`) van en **puntos, íconos y barras**. Para texto o fondos con texto, usá las versiones `-text`, `-tint` y `-fill`.

Nunca comuniques algo **solo** con color: agregá una palabra o un ícono.

---

## 5. Tipografía

En las apps de Shimano se usa **una sola letra: Inter**, en todos los dispositivos. Es provisional: la oficial es **Transformed Frutiger** y falta la licencia web. El detalle está en la [sección 17](#17-tipografía-corporativa-shimano).

- En el código se usa `inherit` o `var(--font-app)`. Nunca se escribe el nombre de una fuente.
- La letra del sistema (San Francisco, Segoe UI, Roboto) queda solo como reemplazo si Inter no carga.
- **No incluyas los archivos de San Francisco en la web**, porque su licencia no lo permite.

| Nivel | Tamaño | Peso | Espaciado | Uso |
|---|---:|---:|---:|---|
| Título grande | 34 px | 700 | −0,026 em | Nombre de la pantalla |
| Título | 22 px | 700 | −0,022 em | Ventanas y secciones |
| Encabezado | 17 px | 600 | −0,015 em | Tarjetas y filas |
| Cuerpo | 16 px | 400 | −0,01 em | Texto general y campos |
| Secundario | 14 px | 400 | −0,01 em | Descripciones |
| Nota | 12 px | 400 | 0 | Fechas y aclaraciones |

**Reglas**

- Cuanto más grande la letra, más juntas las letras.
- Máximo tres tamaños por pantalla.
- Pesos: 400, 600 y 700. Evitá 800 y 900.
- **Nada de MAYÚSCULAS sostenidas** en botones, títulos ni etiquetas. Las siglas sí.
- Mínimo 12 px. Solo la barra inferior del celular puede usar 11.
- Los números que se comparan van con `tabular-nums` y alineados a la derecha.

---

## 6. Espacio, esquinas y sombras

### Espacio: múltiplos de 4

`4 · 8 · 12 · 16 · 24 · 32 · 48`

- Entre un ícono y su texto: 8.
- Dentro de una tarjeta: 16.
- Entre tarjetas: 12.
- Entre secciones: 32.
- Margen lateral: 16 en celular y 24 o más en computadora.

Lo que está relacionado va cerca. Si dudás entre poner una línea o más espacio, poné espacio.

### Esquinas

| Elemento | Radio |
|---|---:|
| Campos | 10 px |
| Tarjetas | 14 px |
| Ventanas | 16 px |
| Hojas del celular | 20 px arriba |
| Botones y etiquetas | Píldora |

**Esquinas anidadas:** radio de adentro = radio de afuera − separación. Una tarjeta de 14 con 4 de margen lleva adentro algo de 10.

### Sombras

Suaves, difusas y siempre hacia abajo. Tres niveles: tarjeta, elemento elevado y ventana. Nunca de color ni con bordes duros.

---

## 7. Componentes

### 7.1 Botones

```html
<button class="btn btn-primary">Guardar</button>
<button class="btn btn-tinted">Agregar foto</button>
<button class="btn btn-gray">Cancelar</button>
<button class="btn btn-danger">Eliminar</button>
```

- Un solo `btn-primary` por pantalla o ventana.
- Alto mínimo de 44 px.
- El texto es un verbo: "Guardar", "Enviar pedido". Nunca "OK" ni "Aceptar".
- Mientras procesa: deshabilitado y con "Guardando…".

### 7.2 Campos

```html
<div class="field">
  <label for="importe">Importe</label>
  <input class="input" id="importe" inputmode="decimal" aria-describedby="importe-err" aria-invalid="true">
  <p class="field-error" id="importe-err">Ingresá un importe mayor a 0.</p>
</div>
```

- La etiqueta va siempre visible, arriba. El texto de ejemplo no la reemplaza.
- `inputmode` abre el teclado correcto del celular.
- El error va debajo del campo y dice cómo resolverlo.

### 7.3 Control segmentado

```html
<div class="segmented" role="tablist" aria-label="Pedidos">
  <button role="tab" aria-selected="true">Pendientes</button>
  <button role="tab" aria-selected="false">Confirmados</button>
</div>
```

De 2 a 5 opciones cortas. Con más, usá una lista desplegable.

### 7.4 Lista agrupada

```html
<ul class="list">
  <li>Notificaciones <input class="switch end" type="checkbox" role="switch" aria-label="Notificaciones" checked></li>
  <li>Zona <span class="end">Litoral</span></li>
</ul>
```

Es el patrón más reconocible de iOS. Sirve para ajustes, detalles y menús.

### 7.5 Tarjeta con estado

```html
<article class="card">
  <h3 class="t-head">Combustible</h3>
  <p class="t-sub num">$ 45.000 · 14/12/2026</p>
  <span class="tag tag-warn">Pendiente</span>
</article>
```

El estado se lee en la etiqueta. No pintes toda la tarjeta.

### 7.6 Tabla

```html
<div class="table-wrap">
  <table class="table">
    <thead><tr><th>Producto</th><th class="n">Cantidad</th></tr></thead>
    <tbody><tr><td>Caña</td><td class="n">12</td></tr></tbody>
  </table>
</div>
```

- Encabezado gris claro. Nunca negro ni azul.
- Solo líneas horizontales.
- En el celular, si hay más de 4 columnas, convertí cada fila en una tarjeta.

### 7.7 Ventana

```html
<dialog class="dialog" id="borrar" aria-labelledby="borrar-t">
  <header><h2 class="t-title" id="borrar-t">¿Eliminar el pedido 1049?</h2></header>
  <div class="body"><p>No se puede deshacer.</p></div>
  <footer>
    <button class="btn btn-gray" onclick="borrar.close()">Conservar</button>
    <button class="btn btn-danger">Eliminar pedido</button>
  </footer>
</dialog>
<button class="btn btn-tinted" onclick="borrar.showModal()">Eliminar…</button>
```

- `<dialog>` con `showModal()` resuelve solo el foco y la tecla Escape.
- El título pregunta algo concreto y el botón repite el verbo.
- En el celular se convierte en hoja inferior.
- No abras una ventana encima de otra.

### 7.8 Aviso flotante

```html
<div class="toast" role="status">Pedido guardado</div>
```

Dura unos 3 segundos. Solo para confirmar. **Los errores no van acá**, porque desaparecen antes de leerse.

### 7.9 Pantalla vacía

Tres partes: qué es esto, por qué está vacío y qué hacer ahora.

```html
<div class="card" style="text-align:center;padding:48px 24px">
  <h3 class="t-head">Todavía no hay rendiciones</h3>
  <p class="t-sub" style="margin:6px 0 20px">Cuando cargues un gasto, aparece acá.</p>
  <button class="btn btn-primary">Rendir gasto</button>
</div>
```

### 7.10 Carga

- Menos de 0,3 segundos: no muestres nada.
- Hasta 2 segundos: girador discreto.
- Más: siluetas grises con la forma del contenido.
- Con avance conocido: barra de progreso.

### 7.11 Íconos

Trazo fino y parejo, de 20 a 24 px, todos de la misma familia. Lucide, Phosphor y Tabler son alternativas libres. SF Symbols es solo para apps de Apple. No uses emojis como íconos: cambian en cada dispositivo.

---

## 8. Movimiento

| Qué | Duración | Curva |
|---|---:|---|
| Presionar | 100 ms | `ease-out` |
| Color, borde, halo | 150 ms | `ease-out` |
| Cambio de pestaña, interruptor | 200 ms | `--ease` |
| Abrir ventana u hoja | 400 ms | `--ease` |
| Cerrar | 250 ms | `--ease` |

La curva `cubic-bezier(0.32, 0.72, 0, 1)` arranca rápido y frena suave. Es la que da la sensación de iOS.

- Animá solo `transform` y `opacity`, para que no se trabe.
- Cerrar es más rápido que abrir.
- La respuesta empieza **al apoyar el dedo**, no al levantarlo.
- El usuario puede interrumpir cualquier animación.
- Nada se mueve solo ni en bucle, salvo una carga.

---

## 9. Materiales: el vidrio esmerilado

```css
background: rgba(255, 255, 255, 0.88);
backdrop-filter: blur(20px) saturate(180%);
```

**Dónde sí:** barra superior, barra inferior, menús y fondo detrás de una ventana.

**Dónde no:** tarjetas, tablas o texto largo. Tampoco uno encima de otro.

Es costoso para celulares modestos: usá dos por pantalla como máximo. Con opacidad menor a 0,8 el texto puede volverse ilegible según lo que pase detrás.

---

## 10. Celular

- **Zona de toque:** 44 × 44 px como mínimo, con 8 de separación.
- **Acciones principales abajo**, donde llega el pulgar.
- **Barra inferior** de 3 a 5 destinos, con ícono y texto.
- **Campos de 16 px o más.** Si no, el iPhone hace zoom solo.
- **Altura con `100dvh`**, no `100vh`, para que el navegador no tape los botones.
- **Respetá el borde del equipo** con `env(safe-area-inset-bottom)` y este encabezado:

```html
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
```

Nunca bloquees el zoom con `user-scalable=no`.

---

## 11. Accesibilidad

| Control | Mínimo |
|---|---|
| Contraste de texto normal | 4,5 a 1 |
| Contraste de texto grande (24 px, o 19 px en negrita) | 3 a 1 |
| Contraste de bordes e íconos necesarios | 3 a 1 |
| Zona de toque | 44 × 44 px |
| Foco de teclado | Siempre visible |

- Se puede usar todo con Tab, Enter y Escape.
- Cada campo tiene su `<label>`.
- Los botones que son solo un ícono llevan `aria-label`.
- Usá `<button>` para acciones y `<a>` para navegar. Nunca un `<div onclick>`.
- Respetá `prefers-reduced-motion` y `prefers-reduced-transparency`. Ya están en la hoja base.

---

## 12. Textos de la interfaz

| En lugar de | Escribí |
|---|---|
| ERROR: VALIDACIÓN FALLIDA | Ingresá un importe mayor a 0. |
| ¿Está seguro? Sí / No | ¿Eliminar el pedido 1049? · Conservar / Eliminar |
| Operación exitosa | Pedido guardado |
| Click aquí | Ver detalle |
| No hay datos | Todavía no hay pedidos |

Frases cortas, sin signos de exclamación y sin jerga técnica. Solo la primera letra en mayúscula.

---

## 13. Modo oscuro

Es opcional. Agregalo únicamente si **todos** los colores salen de variables. A medias queda peor que no tenerlo.

```css
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --bg: #000000;  --surface: #1c1c1e;  --fill: rgba(120, 120, 128, 0.36);
    --line: #38383a;  --line-strong: #48484a;
    --text: #f5f5f7;  --text-2: #d1d1d6;  --text-3: #a1a1a6;
    --accent-text: #8ccbf0;  --accent-tint: rgba(73, 162, 218, 0.22);
    --green-text: #6ee08a;  --green-tint: #12311a;
    --orange-text: #ffc266; --orange-tint: #3a2600;
    --red-text: #ff9d96;    --red-tint: #3d1512;
    --shadow-1: none;
  }
  .segmented > [aria-selected='true'] { background: #636366; }
  .tabbar { background: rgba(28, 28, 30, 0.88); }
  .tabbar > [aria-current='page'] { color: var(--accent-text); }
}
```

En oscuro, lo más elevado es **más claro**. Las sombras casi no se ven.

---

## 14. Cómo migrar una app existente

Este orden evita romper pantallas. Es el que se usó en la App Vendedores.

1. **Sacá fotos de todo antes de tocar.** Cada pantalla, en 390 px y en 1280 px.
2. **Unificá la paleta.** Llevá los colores a variables. Es el paso que más rinde: un cambio arregla cientos de lugares.
3. **Creá una hoja nueva** que se cargue al final. No edites la vieja al principio: para volver atrás alcanza con quitar una línea.
4. **Botones primero,** después campos, encabezados, tarjetas y tablas.
5. **Cargá datos de prueba.** Las pantallas vacías esconden los problemas.
6. **Medí el contraste de todos los textos** y comparalo con el de antes. Ninguno puede empeorar.
7. **Revisá las ventanas creadas por código,** que no aparecen en el HTML.
8. **Borrá lo viejo** recién cuando lo nuevo lleve un tiempo estable.

### Trampas frecuentes

- **Cambiar el fondo y olvidar el texto.** Al aclarar un encabezado oscuro, los botones blancos de adentro desaparecen.
- **Los estilos escritos en el HTML ganan.** Se pisan con `!important` o con `[style*='background:#0f172a']`. Usalo solo como puente.
- **Un selector con `#id` le gana a cualquier clase.**
- **Los colores puestos por JavaScript cambian de formato:** `#0f172a` pasa a ser `rgb(15, 23, 42)` y el selector anterior no lo encuentra.
- **La app guardada en el teléfono muestra la versión vieja.** Si usa service worker, subí la versión y agregá el archivo nuevo a su lista.

### Contraste rápido desde la consola

```js
const L = (h) => {
  const [r, g, b] = h.match(/\w\w/g).map((x) => {
    const v = parseInt(x, 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contraste = (a, b) => {
  const [x, y] = [L(a), L(b)].sort((m, n) => n - m);
  return ((x + 0.05) / (y + 0.05)).toFixed(2);
};
contraste('ffffff', '2d7cae'); // tiene que dar 4.5 o más
```

---

## 15. Errores comunes

| Error | En su lugar |
|---|---|
| Cada módulo con su color de botón | Un solo color de acción |
| Encabezados con degradé | Blanco con título oscuro |
| Tarjetas con borde de color y fondo de color | Tarjeta blanca con etiqueta |
| Texto gris claro `#86868B` en letra chica | `#6E6E73` |
| Vidrio esmerilado en todos lados | Solo barras y fondo de ventanas |
| Tres botones llenos juntos | Uno lleno, el resto en tinte o gris |
| Íconos con emojis | Una familia de íconos |
| Animaciones de rebote en todo | Movimientos cortos que frenan suave |
| Copiar el logo, las tipografías o los íconos de Apple | Inspirarse en los principios |

---

## 16. Lista de control

**Aspecto**
- [ ] Hay un solo botón lleno por pantalla.
- [ ] Todos los colores salen de variables.
- [ ] No hay MAYÚSCULAS sostenidas.
- [ ] No hay más de tres tamaños de letra por pantalla.
- [ ] Los espacios son múltiplos de 4.

**Uso**
- [ ] Todo lo que se toca mide 44 px o más.
- [ ] Todo lo que se toca reacciona al instante.
- [ ] Las acciones irreversibles piden confirmación con el verbo exacto.
- [ ] Están resueltos los estados vacío, cargando y error.

**Accesibilidad**
- [ ] Los textos llegan a 4,5 a 1 de contraste.
- [ ] Se puede usar con teclado y el foco se ve.
- [ ] Respeta la reducción de movimiento.
- [ ] Nada depende solo del color.

**Celular**
- [ ] Probado a 390 px de ancho.
- [ ] Los campos usan 16 px o más.
- [ ] Nada queda tapado por la barra del equipo.
- [ ] No hay desplazamiento horizontal, salvo en tablas.

---

## 17. Tipografía corporativa Shimano

Vale para las apps de Shimano y completa la sección 5, donde están los tamaños, pesos y espaciados.

### Familia oficial

**Transformed Frutiger**, según *Shimano Corporate Identity Guidelines (2019)*.

| Variante | Condensación | Uso |
|---|---|---|
| Light | 80–85% | Texto secundario |
| Roman | 80% | Texto general, subtítulos y métricas |
| Bold | 75–80% | Títulos, subtítulos y métricas |
| Black | 75–80% | Solo si el manual lo pide |

Necesita archivos y licencia para web. Hasta tenerlos, no se usa.

### Alternativa provisional: Inter

**Inter no es la tipografía corporativa oficial.** Es libre (licencia SIL OFL 1.1) y se usa mientras no haya licencia de Frutiger.

| Frutiger | Peso en Inter |
|---|---:|
| Light | 300 |
| Roman | 400 |
| Bold | 700 |
| Black | 900 |

### Criterios de aplicación

- Una sola familia en toda la app: textos, botones, campos, tablas, códigos, gráficos, mapa y avisos.
- Al cambiar la letra de una app existente se mantienen los pesos y tamaños que ya tenía.
- La condensación nunca se simula con CSS (`transform`, `font-stretch`).
- El logotipo Shimano no lleva esta letra: es un recurso gráfico oficial.

### Configuración global

En App Vendedores está en `styles/tipografia.css`, el único lugar que nombra una fuente:

- `--font-app`: la familia y sus reemplazos si no carga.
- Los archivos están en `fonts/`: no dependen de otro sitio y funcionan sin conexión.
- `size-adjust: 94%` achica Inter de forma pareja, sin deformarla, para que ocupe lo mismo que la letra anterior.
- `tabular-nums` en toda la app, para que las columnas de números queden alineadas.

### Reglas para futuros componentes

- Usar `inherit` o `var(--font-app)`. Nunca escribir el nombre de una fuente.
- En gráficos dibujados en canvas, leer `--font-app` con `getComputedStyle`: el canvas no hereda la letra.
- Los códigos y números usan la misma letra, no una monoespaciada.
- La prueba `tests/unit/tipografia.test.js` falla si alguien agrega otra fuente.
