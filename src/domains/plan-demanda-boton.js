// Plan de demanda: muestra el botón a quien tiene la sección habilitada.
// Lo llama applyRolePermissions. La pantalla es un chunk aparte
// (plan-demanda.js) y el permiso real lo controla el servidor.
import { accesoPlanDemanda } from '../pure/plan-demanda-acceso.js';

let consulta = 0;

/** @param {{ db: any, rol: string, vendedor: string }} x */
export async function mostrarBotonPlanDemanda({ db, rol, vendedor }) {
  const boton = document.getElementById('plan-demanda-btn');
  if (!boton) return;
  boton.style.display = 'none';
  const mia = ++consulta;
  if (!db || !['admin', 'gerente', 'vendedor', 'interno'].includes(rol)) return;
  try {
    const flags = (await db.doc('app_config/feature_flags').get()).data();
    if (mia !== consulta) return;
    if (accesoPlanDemanda({ flags, rol, vendedor }).entra) boton.style.display = '';
  } catch (e) {
    console.warn('[plan-demanda] no se pudo leer el permiso', /** @type {any} */ (e)?.code || e);
  }
}

Object.assign(window, { mostrarBotonPlanDemanda });
