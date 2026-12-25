// @ts-check
/**
 * Celulares de doble verificación de los administradores: estado, aprobación
 * y reinicio. El celular aprobado vive en `admin_2fa/{uid}.factorId` y solo lo
 * escribe el servidor. Los celulares reales se leen siempre de Firebase Auth:
 * nunca se confía en un identificador que mande el navegador.
 */
import { createHash } from 'node:crypto';
import { exigirRolDelQueLlama, leerRolDelQueLlama, normalizeRole } from './rol-efectivo.js';

/**
 * @typedef {{ db: any, authAdmin: any, ahora?: () => any, exigir2fa?: boolean }} Deps
 * @typedef {'falta'|'falta_aprobar'|'aprobado'} Estado
 */

/**
 * @param {string} code
 * @param {string} message
 */
const error = (code, message) => Object.assign(new Error(message), { code });

/**
 * Código que la persona le dicta a quien la aprueba. Identifica al celular
 * exacto: si otro celular ocupa su lugar, el código cambia.
 * @param {string} uid
 * @param {string} factorId
 */
export function codigoCorto(uid, factorId) {
  const n = createHash('sha256').update(`${uid}|${factorId}`).digest().readUInt32BE(0);
  return String(n % 1_000_000).padStart(6, '0');
}

/** @param {Deps} deps @param {string} uid @returns {Promise<any[]>} */
async function celularesDe(deps, uid) {
  const u = await deps.authAdmin.getUser(uid);
  return (u.multiFactor && u.multiFactor.enrolledFactors) || [];
}

/** @param {Deps} deps @param {string} coleccion @param {string} uid @returns {Promise<any>} */
async function leer(deps, coleccion, uid) {
  const snap = await deps.db.collection(coleccion).doc(uid).get();
  return snap.exists ? snap.data() || {} : null;
}

/** El único celular que da códigos, o null. @param {any[]} celulares */
const unicoTotp = (celulares) =>
  celulares.length === 1 && celulares[0].factorId === 'totp' ? celulares[0].uid : null;

/** @param {any[]} celulares @param {any} doc @returns {Estado} */
export function estadoDe(celulares, doc) {
  if (!celulares.length) return 'falta';
  const id = unicoTotp(celulares);
  return id && doc && doc.factorId === id ? 'aprobado' : 'falta_aprobar';
}

/**
 * Quien aprueba o reinicia tiene que ser administrador con su propio celular
 * aprobado, aunque la doble verificación todavía no sea obligatoria.
 * @param {Deps} deps
 * @param {any} auth
 * @param {unknown} targetUid
 * @returns {Promise<string>}
 */
async function validarOperacion(deps, auth, targetUid) {
  const { role } = await exigirRolDelQueLlama(deps.db, auth, { exigir: true });
  if (role !== 'admin') throw error('permission-denied', 'Solo un administrador puede hacer esto.');
  if (typeof targetUid !== 'string' || !targetUid) {
    throw error('invalid-argument', 'Falta indicar la persona.');
  }
  if (targetUid === auth.uid) {
    throw error('permission-denied', 'Esto lo tiene que hacer otro administrador, no vos.');
  }
  await validarQueEsAdmin(deps, targetUid);
  return targetUid;
}

/** @param {Deps} deps @param {string} uid */
export async function validarQueEsAdmin(deps, uid) {
  const doc = await leer(deps, 'roles', uid);
  if (normalizeRole(doc && doc.role) !== 'admin') {
    throw error('failed-precondition', 'Esa persona no es administradora.');
  }
}

/** @param {Deps} deps @param {string} op @param {string} uid @param {string} targetUid */
const registrar = (deps, op, uid, targetUid) =>
  deps.db
    .collection('operations_log')
    .add({ type: 'admin_2fa', op, uid, targetUid, at: new Date().toISOString() });

/**
 * Comprueba el código contra el celular real y devuelve cuál es.
 * @param {Deps} deps @param {string} uid @param {unknown} codigo @returns {Promise<string>}
 */
export async function celularDelCodigo(deps, uid, codigo) {
  const factorId = unicoTotp(await celularesDe(deps, uid));
  if (!factorId) {
    throw error(
      'failed-precondition',
      'Esa persona tiene que tener un solo celular activado. Reiniciale la doble verificación y que lo active de nuevo.'
    );
  }
  const escrito = typeof codigo === 'string' ? codigo.replace(/\s/g, '') : '';
  if (escrito !== codigoCorto(uid, factorId)) {
    throw error(
      'invalid-argument',
      'Ese código no corresponde al celular de esa persona. Pedíselo de nuevo, en persona o por teléfono.'
    );
  }
  return factorId;
}

/**
 * Sin control de permisos: lo hace quien llama.
 * @param {Deps} deps @param {string} uid @param {unknown} codigo @param {string} por
 */
export async function guardarAprobacion(deps, uid, codigo, por) {
  const factorId = await celularDelCodigo(deps, uid, codigo);
  await deps.db
    .collection('admin_2fa')
    .doc(uid)
    .set({
      factorId,
      aprobadoPor: por,
      aprobadoEn: deps.ahora ? deps.ahora() : new Date(),
    });
  await registrar(deps, 'aprobar', por, uid);
}

/**
 * @param {Deps} deps
 * @param {{ auth: any, targetUid: unknown, codigo: unknown }} p
 */
export async function aprobarCelular(deps, { auth, targetUid, codigo }) {
  const uid = await validarOperacion(deps, auth, targetUid);
  await guardarAprobacion(deps, uid, codigo, auth.uid);
  return { ok: true };
}

/**
 * Celular perdido. La aprobación se borra primero: si algo falla después, la
 * cuenta queda sin permisos y no al revés. Sin control de permisos: lo hace
 * quien llama.
 * @param {Deps} deps @param {string} uid @param {string} por
 */
export async function quitarCelular(deps, uid, por) {
  await deps.db.collection('admin_2fa').doc(uid).delete();
  await deps.authAdmin.updateUser(uid, { multiFactor: { enrolledFactors: null } });
  await deps.authAdmin.revokeRefreshTokens(uid);
  await registrar(deps, 'reiniciar', por, uid);
}

/**
 * @param {Deps} deps
 * @param {{ auth: any, targetUid: unknown }} p
 */
export async function reiniciarCelular(deps, { auth, targetUid }) {
  const uid = await validarOperacion(deps, auth, targetUid);
  await quitarCelular(deps, uid, auth.uid);
  return { ok: true };
}

/**
 * Estado propio. No exige el celular: es lo que necesita ver quien todavía no lo tiene.
 * @param {Deps} deps
 * @param {{ auth: any }} p
 * @returns {Promise<{ estado: Estado, codigo?: string }>}
 */
export async function miEstado(deps, { auth }) {
  const { role } = await leerRolDelQueLlama(deps.db, auth, { exigir: false });
  if (role !== 'admin') throw error('permission-denied', 'Es solo para administradores.');
  const [celulares, doc] = await Promise.all([
    celularesDe(deps, auth.uid),
    leer(deps, 'admin_2fa', auth.uid),
  ]);
  const estado = estadoDe(celulares, doc);
  const id = unicoTotp(celulares);
  const enEstaSesion = auth.token?.firebase?.second_factor_identifier;
  return estado === 'falta_aprobar' && id && enEstaSesion === id
    ? { estado, codigo: codigoCorto(auth.uid, id) }
    : { estado };
}

/**
 * Para el Panel: el estado de cada administrador.
 * @param {Deps} deps
 * @param {{ auth: any }} p
 * @returns {Promise<Record<string, Estado>>}
 */
export async function estadosDeAdmins(deps, { auth }) {
  const { role } = await exigirRolDelQueLlama(deps.db, auth, { exigir: deps.exigir2fa });
  if (role !== 'admin') throw error('permission-denied', 'Es solo para administradores.');
  const { docs } = await deps.db.collection('roles').where('role', '==', 'admin').get();
  const pares = await Promise.all(
    docs.map(async (/** @type {any} */ d) => {
      try {
        const [celulares, doc] = await Promise.all([
          celularesDe(deps, d.id),
          leer(deps, 'admin_2fa', d.id),
        ]);
        return [[d.id, estadoDe(celulares, doc)]];
      } catch (e) {
        // Por ejemplo, un rol sin cuenta: esa fila sale "Sin datos" y las demás siguen.
        console.warn('[admin-2fa] estado', /** @type {any} */ (e)?.code);
        return [];
      }
    })
  );
  return Object.fromEntries(pares.flat());
}
