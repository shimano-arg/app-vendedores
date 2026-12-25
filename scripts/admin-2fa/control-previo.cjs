// @ts-check
'use strict';
/**
 * Control de solo lectura antes de hacer obligatoria la doble verificación.
 * Termina con error si alguien se quedaría afuera. El archivo de personas dice
 * qué cuentas son de la misma persona ({"uid": "persona"}); es local y no se
 * sube al repositorio.
 */
const { guardOrExit } = require('../_lib/safe-target.cjs');

const USO =
  'Uso: node scripts/admin-2fa/control-previo.cjs --project <id> --personas <archivo.json>';

/**
 * @param {any} deps
 * @param {Record<string, string>} personas
 */
async function controlar({ db, authAdmin }, personas) {
  const { estadoDe } = await import('../../functions/core/admin-2fa-core.js');
  const { normalizeRole } = await import('../../functions/core/rol-efectivo.js');
  const cuentas = [];
  const frenos = [];
  const aprobadas = new Set();
  // Se leen todos y se filtran acá para no perder un rol escrito distinto.
  const { docs } = await db.collection('roles').get();
  for (const d of docs) {
    const rol = normalizeRole(d.data()?.role);
    if (rol !== 'admin' && rol !== 'gerente') continue;
    const uid = d.id;
    const persona = String(personas[uid] || '').trim();
    if (!persona) frenos.push(`${uid} (${rol}): no figura en el archivo de personas`);

    let celulares = null;
    try {
      celulares = (await authAdmin.getUser(uid)).multiFactor?.enrolledFactors || [];
    } catch (e) {
      if (/** @type {any} */ (e).code !== 'auth/user-not-found') throw e;
    }
    const snap = await db.collection('admin_2fa').doc(uid).get();
    const doc = snap.exists ? snap.data() : null;
    const estado = celulares ? estadoDe(celulares, doc) : 'sin cuenta';
    cuentas.push({ uid, rol, persona, estado });
    if (rol !== 'admin') continue;
    if (estado === 'aprobado') {
      if (persona) aprobadas.add(persona.toLowerCase());
    } else if (estado === 'sin cuenta') frenos.push(`${uid}: no tiene cuenta`);
    else if (estado === 'falta') frenos.push(`${uid}: falta activar`);
    else if (doc) frenos.push(`${uid}: el celular aprobado no es el actual`);
    else frenos.push(`${uid}: falta aprobar`);
  }
  // Con alguien pendiente, contar personas solo repite el mismo aviso.
  if (!frenos.length && aprobadas.size < 2) {
    frenos.push(`hay ${aprobadas.size} persona aprobada y tienen que ser 2 o más`);
  }
  return { cuentas, frenos };
}

module.exports = { controlar };

if (require.main === module) {
  (async () => {
    const t = await guardOrExit({ requiresWrite: false });
    if (t.rest.length !== 2 || t.rest[0] !== '--personas') throw new Error(USO);
    const personas = JSON.parse(require('node:fs').readFileSync(t.rest[1], 'utf8'));
    const { conectar } = require('./conectar.cjs');
    const { cuentas, frenos } = await controlar(conectar(t.project), personas);
    for (const c of cuentas) {
      process.stdout.write(`${c.rol}\t${c.persona || '?'}\t${c.uid}\t${c.estado}\n`);
    }
    if (!frenos.length) {
      process.stdout.write('Todo en orden.\n');
      return;
    }
    process.stdout.write(`FRENA:\n- ${frenos.join('\n- ')}\n`);
    process.exitCode = 1;
  })().catch((e) => {
    process.stderr.write(`${e.message}\n`);
    process.exit(1);
  });
}
