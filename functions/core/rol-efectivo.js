// @ts-check
/**
 * Rol efectivo de quien llama. Un administrador necesita, además del rol, haber
 * entrado con doble verificación y con el celular aprobado en `admin_2fa/{uid}`.
 * Los demás roles no cambian.
 */

/** Con `false`, la doble verificación está disponible pero no se exige. */
export const EXIGIR_2FA_ADMIN = false;

/**
 * Normaliza un rol crudo (trim + minúsculas). Solo acepta string: cualquier
 * otro tipo (array, objeto, número, booleano) devuelve '' y nunca coincide
 * con un rol aprobado. Evita que `['admin']` pase por `String(['admin'])`.
 * @param {unknown} role
 * @returns {string}
 */
export function normalizeRole(role) {
  if (typeof role !== 'string') return '';
  return role.trim().toLowerCase();
}

/**
 * @param {{role: unknown, token: any, doc2fa: any, exigir: boolean}} p
 * @returns {string|null} rol normalizado; `null` si no tiene un rol que valga.
 */
export function rolEfectivo({ role, token, doc2fa, exigir }) {
  const rol = normalizeRole(role);
  if (!rol) return null;
  if (rol !== 'admin' || !exigir) return rol;
  const sesion = (token && token.firebase) || {};
  const aprobado = doc2fa && doc2fa.factorId;
  const vale =
    sesion.sign_in_second_factor === 'totp' &&
    typeof aprobado === 'string' &&
    aprobado !== '' &&
    sesion.second_factor_identifier === aprobado;
  return vale ? rol : null;
}

/** Aviso para el administrador que entró sin la doble verificación. */
export const MENSAJE_FALTA_2FA =
  'Para usar tu cuenta de administrador tenés que entrar con la doble verificación.';

/**
 * Lee el rol de quien llama. Es el ÚNICO lugar que decide si un administrador
 * vale (lo controla tests/unit/rol-del-que-llama.test.js). Si una lectura
 * falla, el error se propaga: cada función ya sabe qué hacer.
 *
 * @param {any} db
 * @param {{uid: string, token?: any}} auth
 * @param {{exigir?: boolean}} [opts]
 * @returns {Promise<{role: string|null, data: any, faltaCelular: boolean}>}
 *   `data` es el documento; con `faltaCelular`, su `role` sale vacío para no usarlo sin querer.
 */
export async function leerRolDelQueLlama(db, auth, { exigir = EXIGIR_2FA_ADMIN } = {}) {
  const snap = await db.collection('roles').doc(auth.uid).get();
  const doc = snap && snap.exists !== false ? snap.data() || null : null;
  if (!doc) return { role: null, data: null, faltaCelular: false };
  const esAdmin = normalizeRole(doc.role) === 'admin';
  let doc2fa = null;
  if (esAdmin && exigir) {
    const s2 = await db.collection('admin_2fa').doc(auth.uid).get();
    doc2fa = s2 && s2.exists !== false ? s2.data() || null : null;
  }
  const role = rolEfectivo({ role: doc.role, token: auth.token, doc2fa, exigir });
  const faltaCelular = esAdmin && !role;
  return { role, data: faltaCelular ? { ...doc, role: '' } : doc, faltaCelular };
}

/**
 * Igual que `leerRolDelQueLlama`, pero rechaza al administrador sin celular
 * aprobado. Hace falta donde no alcanza con dejarlo sin rol: permisos por
 * email, o por ser dueño del pedido.
 *
 * @param {any} db
 * @param {{uid: string, token?: any}} auth
 * @param {{exigir?: boolean}} [opts]
 */
export async function exigirRolDelQueLlama(db, auth, opts = {}) {
  const r = await leerRolDelQueLlama(db, auth, opts);
  if (r.faltaCelular) {
    throw Object.assign(new Error(MENSAJE_FALTA_2FA), {
      code: 'permission-denied',
      details: { errorCode: 'ADMIN_2FA_REQUIRED' },
    });
  }
  return r;
}
