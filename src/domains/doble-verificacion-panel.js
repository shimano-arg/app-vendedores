// @ts-check
/** Estado de la doble verificación de los administradores en el Panel Usuarios. */

const w = /** @type {any} */ (globalThis);

/** @type {Record<string, string>} */
const TEXTOS = { aprobado: 'Activada', falta_aprobar: 'Falta aprobar', falta: 'Falta activar' };
/** @type {Record<string, string[]>} */
const PROPIOS = { falta: ['Activar'], falta_aprobar: ['Ver mi código'] };
/** @type {Record<string, string[]>} */
const AJENOS = { falta_aprobar: ['Aprobar', 'Reiniciar'], aprobado: ['Reiniciar'] };

/** @param {string|undefined} estado @param {boolean} esPropia */
export function queMostrar(estado, esPropia) {
  const e = String(estado);
  return { texto: TEXTOS[e] || 'Sin datos', botones: (esPropia ? PROPIOS : AJENOS)[e] || [] };
}

/**
 * @typedef {{
 *   preguntar: (texto: string) => string|null,
 *   avisar: (texto: string) => void,
 *   llamar: (funcion: string, datos: any) => Promise<any>,
 *   refrescar: () => any,
 * }} Deps
 */

/** @param {Deps} d @param {string} funcion @param {any} datos @param {string} listo */
async function ejecutar(d, funcion, datos, listo) {
  try {
    await d.llamar(funcion, datos);
  } catch (e) {
    // Los avisos del servidor ya dicen qué pasó y qué hacer.
    const texto = /** @type {any} */ (e)?.message;
    d.avisar(texto || 'No se pudo completar. Probá de nuevo en un minuto.');
    return;
  }
  d.avisar(listo);
  await d.refrescar();
}

/** @param {string} uid @param {string} email @param {Deps} d */
export async function aprobarDesdePanel(uid, email, d) {
  const codigo = d.preguntar(
    `Aprobar el celular de ${email}.\n\nPedile el código en persona o por teléfono y escribilo acá (6 números):`
  );
  if (!codigo) return;
  await ejecutar(
    d,
    'aprobar2faDeCF',
    { targetUid: uid, codigo },
    `Listo: el celular de ${email} quedó aprobado.`
  );
}

/** @param {string} uid @param {string} email @param {Deps} d */
export async function reiniciarDesdePanel(uid, email, d) {
  const r = d.preguntar(
    `Se va a cerrar la sesión de ${email} y va a tener que activar un celular nuevo. Escribí SI para seguir:`
  );
  if (
    String(r || '')
      .trim()
      .toUpperCase() !== 'SI'
  ) {
    return;
  }
  await ejecutar(
    d,
    'reiniciar2faCF',
    { targetUid: uid },
    `Listo. ${email} tiene que entrar de nuevo y activar su celular.`
  );
}

/** Lugar vacío; lo completa `pintarDobleVerificacion`. @param {string} uid @param {string} email */
export const celdaDobleVerificacion = (uid, email) =>
  `<div data-dv-uid="${w.escapeAttr(uid)}" data-dv-email="${w.escapeAttr(email || '')}" style="font-size:10px;line-height:1.6">...</div>`;

const llamar = async (/** @type {string} */ funcion, /** @type {any} */ datos) =>
  (await w.firebase.app().functions('southamerica-east1').httpsCallable(funcion)(datos)).data;

/** Completa el estado de cada administrador. Si falla, el resto del Panel sigue. @param {string} miUid */
export async function pintarDobleVerificacion(miUid) {
  /** @type {Record<string, string>} */
  let estados = {};
  try {
    estados = await llamar('estados2faCF', {});
  } catch (e) {
    console.warn('[2fa] estado del Panel', /** @type {any} */ (e)?.code);
  }
  /** @type {Deps} */
  const d = {
    preguntar: (t) => w.prompt(t),
    avisar: (t) => w.alert(t),
    llamar,
    refrescar: () => pintarDobleVerificacion(miUid),
  };
  for (const celda of document.querySelectorAll('[data-dv-uid]')) {
    const uid = String(celda.getAttribute('data-dv-uid'));
    const { texto, botones } = queMostrar(estados[uid], uid === miUid);
    celda.textContent = texto;
    const email = celda.getAttribute('data-dv-email') || 'esa persona';
    for (const nombre of botones) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'app-btn-pill app-btn-violet';
      b.style.cssText = 'display:block;margin:4px auto 0;padding:5px 6px;font-size:10px';
      b.textContent = nombre;
      b.onclick = async () => {
        b.disabled = true;
        try {
          if (nombre === 'Aprobar') await aprobarDesdePanel(uid, email, d);
          else if (nombre === 'Reiniciar') await reiniciarDesdePanel(uid, email, d);
          else await w.abrirDobleVerificacion();
        } finally {
          b.disabled = false;
        }
      };
      celda.append(b);
    }
  }
}
