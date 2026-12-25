// @ts-check
/** Doble verificación: lo mínimo del arranque. La ventana está en su chunk. */
import { loadChunk } from './loader.js';

/** @param {any} resolver */
async function abrirVentana(resolver) {
  await loadChunk('doble-verificacion');
  return /** @type {any} */ (globalThis).totp2fa.completar(resolver);
}

/**
 * Rodea cualquier ingreso: pide el código solo si Google lo exige.
 * @param {() => Promise<any>} ingresar
 */
export async function conCodigo(ingresar, completar = abrirVentana) {
  try {
    return await ingresar();
  } catch (e) {
    const err = /** @type {any} */ (e);
    if (err?.code !== 'auth/multi-factor-auth-required') throw e;
    try {
      return await completar(err.resolver);
    } catch (e2) {
      if (/** @type {any} */ (e2)?.code) throw e2;
      throw Object.assign(
        new Error('No se pudo abrir el pedido de código. Revisá tu conexión y probá de nuevo.'),
        { code: 'app/codigo-sin-cargar' }
      );
    }
  }
}
