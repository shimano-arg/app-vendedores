// @ts-check
'use strict';
/**
 * Aprobar o reiniciar el celular de un administrador cuando no hay otro
 * administrador que pueda hacerlo desde el Panel. Sin --apply solo comprueba y
 * dice qué haría.
 */
const { guardOrExit } = require('../_lib/safe-target.cjs');

const USO =
  'Uso: node scripts/admin-2fa/emergencia.cjs --project <id> --uid <uid> (--aprobar --codigo <6 números> | --reiniciar) [--apply]';

/**
 * @param {string[]} args lo que queda después de sacar las opciones del control de proyecto
 * @returns {{ uid: string, accion: 'aprobar'|'reiniciar', codigo: string|null }}
 */
function leerPedido(args) {
  /** @type {Record<string, string>} */
  const valores = {};
  const acciones = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--aprobar' || a === '--reiniciar') acciones.push(a.slice(2));
    else if ((a === '--uid' || a === '--codigo') && args[i + 1] && !args[i + 1].startsWith('--')) {
      valores[a.slice(2)] = args[++i];
    } else throw new Error(USO);
  }
  const accion = /** @type {'aprobar'|'reiniciar'} */ (acciones[0]);
  const codigo = valores.codigo || null;
  if (!valores.uid || acciones.length !== 1 || (accion === 'aprobar') !== !!codigo) {
    throw new Error(USO);
  }
  return { uid: valores.uid, accion, codigo };
}

/**
 * @param {any} deps
 * @param {ReturnType<typeof leerPedido>} pedido
 * @param {{ apply: boolean }} opts
 */
async function emergencia(deps, { uid, accion, codigo }, { apply }) {
  const core = await import('../../functions/core/admin-2fa-core.js');
  await core.validarQueEsAdmin(deps, uid);
  if (accion === 'aprobar') {
    if (apply) await core.guardarAprobacion(deps, uid, codigo, 'emergencia');
    else await core.celularDelCodigo(deps, uid, codigo);
  } else if (apply) {
    await core.quitarCelular(deps, uid, 'emergencia');
  }
  return apply ? `Listo: ${accion} ${uid}.` : `Sin cambios. Con --apply haría: ${accion} ${uid}.`;
}

module.exports = { emergencia, leerPedido };

if (require.main === module) {
  (async () => {
    const t = await guardOrExit();
    const pedido = leerPedido(t.rest);
    const { conectar } = require('./conectar.cjs');
    process.stdout.write(`${await emergencia(conectar(t.project), pedido, t)}\n`);
  })().catch((e) => {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  });
}
