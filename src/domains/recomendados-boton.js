// Pedidos recomendados: muestra el botón a quien tiene la sección habilitada.
// Lo llama applyRolePermissions. La pantalla es un chunk aparte
// (pedidos-recomendados.js) y el permiso real lo controla el servidor.
import { puedeVerRecomendados } from '../pure/recomendados-acceso.js';
import { skusRecomendados } from '../pure/recomendados-marca.js';

let consulta = 0;

/** @param {{ db: any, rol: string, vendedor: string }} x */
export async function mostrarBotonRecomendados({ db, rol, vendedor }) {
  const boton = document.getElementById('pedidos-recomendados-btn');
  if (!boton) return;
  boton.style.display = 'none';
  const mia = ++consulta;
  if (!db || !['admin', 'gerente', 'vendedor', 'interno'].includes(rol)) return;
  try {
    const [flags, config] = await Promise.all(
      ['feature_flags', 'recomendados_config'].map(async (id) =>
        (await db.doc(`app_config/${id}`).get()).data()
      )
    );
    // Cambió el usuario mientras se leía: manda la consulta nueva.
    if (mia !== consulta) return;
    if (puedeVerRecomendados({ flags, config, rol, vendedor })) boton.style.display = '';
  } catch (e) {
    console.warn('[recomendados] no se pudo leer el permiso', /** @type {any} */ (e)?.code || e);
  }
}

/** Marca para las tarjetas de órdenes y pedidos, o '' si no vino de acá. */
const chipRecomendado = (/** @type {any} */ doc) =>
  skusRecomendados(doc).size
    ? '<span class="chip-recomendado" title="Trae artículos de Pedidos recomendados">RECOMENDADO</span>'
    : '';

if (typeof window !== 'undefined') {
  Object.assign(window, { mostrarBotonRecomendados, skusRecomendados, chipRecomendado });
}
