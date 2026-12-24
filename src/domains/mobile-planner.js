// @ts-check

/**
 * Planner en el celular: en lugar de deslizar cinco columnas hacia el costado,
 * se elige una etapa y se ve su lista. El tablero lo sigue armando
 * renderPlannerKanban; acá solo se decide qué columna queda a la vista.
 */

/** Etapa elegida por la persona; vacía hasta que toca una. */
let elegida = '';

/**
 * Sin elección, la primera etapa con pedidos. La elegida se respeta aunque
 * quede vacía: si cambiara sola al filtrar, confundiría.
 *
 * @param {{ clave: string, cantidad: number }[]} etapas
 * @param {string} actual
 * @returns {string}
 */
export function etapaVisible(etapas, actual) {
  if (etapas.some((e) => e.clave === actual)) return actual;
  return (etapas.find((e) => e.cantidad > 0) || etapas[0])?.clave || '';
}

export function pintarEtapas() {
  const tablero = document.getElementById('planner-kanban-root');
  if (!tablero?.parentElement) return;
  const columnas = /** @type {HTMLElement[]} */ ([...tablero.querySelectorAll('.planner-col')]);
  const etapas = columnas.map((c) => ({
    clave: c.dataset.col || '',
    nombre: c.querySelector('.planner-col-header > span')?.firstChild?.textContent || '',
    cantidad: Number(c.querySelector('.planner-col-count')?.textContent) || 0,
  }));
  const visible = etapaVisible(etapas, elegida);
  for (const c of columnas) c.classList.toggle('m-visible', c.dataset.col === visible);

  let barra = /** @type {HTMLElement | null} */ (tablero.parentElement.querySelector('.m-etapas'));
  if (!barra) {
    barra = document.createElement('div');
    barra.className = 'm-solo m-etapas';
    barra.addEventListener('click', (e) => {
      const b = /** @type {HTMLElement} */ (e.target).closest('button');
      if (!b?.dataset.etapa) return;
      elegida = b.dataset.etapa;
      pintarEtapas();
      document.getElementById('planner-board-modal-body')?.scrollTo(0, 0);
    });
    tablero.before(barra);
  }
  const corrido = barra.scrollLeft;
  barra.replaceChildren(
    ...etapas.map((e) => {
      const b = document.createElement('button');
      const n = document.createElement('b');
      b.type = 'button';
      b.dataset.etapa = e.clave;
      b.setAttribute('aria-pressed', String(e.clave === visible));
      n.textContent = String(e.cantidad);
      b.append(`${e.nombre} `, n);
      return b;
    })
  );
  barra.scrollLeft = corrido;
}

/**
 * Depósito vuelve a armar todo el contenido un instante después de cada letra
 * del buscador, y el teclado del celular se cerraba. Devuelve el foco y marca
 * el filtro activo, que el index solo distingue por color.
 */
function cuidarDeposito() {
  const caja = document.getElementById('deposito-content');
  if (!caja) return;
  let escribiendo = false;
  caja.addEventListener('input', (e) => {
    escribiendo = /** @type {HTMLElement} */ (e.target).id === 'deposito-search-input';
  });
  new MutationObserver(() => {
    for (const b of caja.querySelectorAll('[onclick^="_setDeposito"]')) {
      const color = /** @type {HTMLElement} */ (b).style.color;
      b.classList.toggle('m-activo', color === 'rgb(255, 255, 255)');
    }
    if (!escribiendo || document.activeElement !== document.body) return;
    escribiendo = false;
    const campo = /** @type {HTMLInputElement | null} */ (
      document.getElementById('deposito-search-input')
    );
    campo?.focus();
    campo?.setSelectionRange(campo.value.length, campo.value.length);
  }).observe(caja, { childList: true });
}

/**
 * Se engancha a las funciones del index; se llama una vez al iniciar.
 * @param {MediaQueryList} movil
 */
export function prepararPlanner(movil) {
  const w = /** @type {any} */ (window);
  const tablero = w.renderPlannerKanban;
  if (typeof tablero === 'function') {
    w.renderPlannerKanban = () => {
      tablero();
      if (movil.matches) pintarEtapas();
    };
    // Al girar una tablet el tablero ya está dibujado, pero sin etapas.
    movil.addEventListener('change', () => {
      if (movil.matches) pintarEtapas();
    });
  }
  cuidarDeposito();
}
