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
