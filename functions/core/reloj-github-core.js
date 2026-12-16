// @ts-check
/**
 * Reloj de los trabajos que corren en GitHub Actions.
 *
 * El `schedule` de GitHub no es confiable: trabajos pensados para cada 5 a 60
 * minutos arrancaban una o dos veces por día. Los pedidos directos
 * (workflow_dispatch) arrancan en segundos, así que el horario lo lleva
 * Cloud Scheduler y GitHub solo ejecuta.
 *
 * En cada vuelta: pide los trabajos que les toca, lee cómo salieron los
 * últimos y lo anota para el Panel de Control.
 *
 * Los workflows de TRABAJOS no llevan `schedule` propio: correrían dos veces y
 * varios mandan correos. Lo controla tests/functions/reloj-github.test.js.
 */

import { createHash } from 'node:crypto';
import { limpiarTexto, SYNC_STATUS_DOC } from './sync-status-core.js';

const API = 'https://api.github.com/repos/shimano-arg/app-vendedores/actions';
export const RELOJ_DOC = 'app_config/reloj_github';
export const GH_STATUS_DOC = 'app_config/gh_actions_status';

const MIN = 60000;
const DIA = 1440 * MIN;
/** Argentina es UTC-3 todo el año. */
const ART = -180 * MIN;
/** Un turno que se atiende más tarde que esto se saltea (no mandar correos a deshora). */
export const TOLERANCIA_MIN = 120;
/** Cuánto se espera para volver a escribir el resumen si nada cambió. */
const REFRESCO_MS = 30 * MIN;

/**
 * @typedef {{cada: number, desfase?: number} | {horas: string[], dias?: number[]}} Horario
 *   `cada`: minutos. `horas`: "HH:MM" de Argentina. `dias`: 0 = domingo.
 * @typedef {{clave: string, workflow: string, horario: Horario, inputs?: Record<string, string>,
 *   titulo?: string}} Trabajo
 *   `titulo`: run-name de la corrida, cuando dos trabajos comparten workflow.
 */

const HABILES = [1, 2, 3, 4, 5];

/** @type {ReadonlyArray<Trabajo>} */
export const TRABAJOS = Object.freeze([
  {
    clave: 'ghBigQuery',
    workflow: 'sync-sap-to-bigquery.yml',
    // La de 22:30 termina después de las 23, cuando se guarda la foto diaria
    // del back order.
    horario: { horas: ['22:30'] },
    inputs: { modo: 'completa', history_months: '12' },
    titulo: 'Sync SAP to BigQuery (completa)',
  },
  {
    clave: 'ghBigQueryNovedades',
    workflow: 'sync-sap-to-bigquery.yml',
    // La de 16:30 termina antes del correo del tablero (17:00).
    horario: { horas: ['07:30', '10:30', '13:30', '16:30'], dias: HABILES },
    inputs: { modo: 'novedades', history_months: '12' },
    titulo: 'Sync SAP to BigQuery (novedades)',
  },
  {
    clave: 'ghPlanVentas',
    workflow: 'sync-sales-plan-to-bq.yml',
    horario: { horas: ['00:20'] },
  },
  {
    clave: 'ghTiposCambio',
    workflow: 'sync-sap-ortt-daily.yml',
    horario: { horas: ['11:00'] },
  },
  {
    clave: 'ghPrecioPromedio',
    workflow: 'snapshot-avgprice-sl.yml',
    horario: { horas: ['01:00'], dias: [1] },
  },
  { clave: 'ghFunciones', workflow: 'sync-cf-health.yml', horario: { cada: 60, desfase: 20 } },
  { clave: 'ghCuota', workflow: 'sync-firestore-quota.yml', horario: { cada: 60, desfase: 35 } },
  { clave: 'ghErrores', workflow: 'sync-sentry-issues.yml', horario: { cada: 60, desfase: 50 } },
  {
    clave: 'ghColecciones',
    workflow: 'sync-collections-growth.yml',
    horario: { horas: ['04:15'] },
  },
  { clave: 'ghArchivos', workflow: 'sync-storage-usage.yml', horario: { horas: ['00:40'] } },
  {
    clave: 'ghControlZonas',
    workflow: 'audit-zona-vendor-master.yml',
    horario: { horas: ['05:00'] },
  },
  { clave: 'ghControlBackorder', workflow: 'bo-daily-audit.yml', horario: { horas: ['07:00'] } },
  {
    clave: 'ghControlAsignacion',
    workflow: 'audit-sobreasig-daily.yml',
    horario: { horas: ['08:00'] },
  },
  {
    clave: 'ghCorreoStock',
    workflow: 'send-stock-snapshot-email.yml',
    horario: { horas: ['16:00'], dias: HABILES },
  },
  {
    clave: 'ghCorreoTablero',
    workflow: 'send-tablero-sar.yml',
    horario: { horas: ['17:00'], dias: HABILES },
  },
  {
    clave: 'ghCorreoCobertura',
    workflow: 'send-pachi-coverage.yml',
    horario: { horas: ['09:00'], dias: [1] },
  },
  {
    clave: 'ghCorreoRendiciones',
    workflow: 'send-rendiciones-email.yml',
    horario: { horas: ['09:00'], dias: [1, 3] },
  },
]);

/**
 * Último turno que ya debería haber arrancado.
 * @param {Horario} horario
 * @param {number} ahora
 * @returns {number}
 */
export function ultimoTurno(horario, ahora) {
  if ('cada' in horario) {
    const paso = horario.cada * MIN;
    const desfase = (horario.desfase || 0) * MIN;
    return Math.floor((ahora - desfase) / paso) * paso + desfase;
  }
  const hoy = Math.floor((ahora + ART) / DIA) * DIA;
  for (let atras = 0; atras <= 7; atras++) {
    const dia = hoy - atras * DIA;
    if (horario.dias && !horario.dias.includes(new Date(dia).getUTCDay())) continue;
    const turnos = horario.horas
      .map((h) => dia - ART + (Number(h.slice(0, 2)) * 60 + Number(h.slice(3))) * MIN)
      .filter((t) => t <= ahora);
    if (turnos.length) return Math.max(...turnos);
  }
  return 0;
}

/**
 * Qué trabajos arrancar. La primera vez solo anota los turnos: publicar esta
 * función no tiene que disparar todos los correos juntos.
 *
 * @param {Record<string, number>} turnos último turno atendido de cada trabajo
 * @param {number} ahora
 */
export function decidirArranques(turnos, ahora) {
  /** @type {Array<{trabajo: Trabajo, turno: number}>} */
  const arrancar = [];
  /** @type {Record<string, number>} */
  const nuevos = {};
  for (const trabajo of TRABAJOS) {
    const turno = ultimoTurno(trabajo.horario, ahora);
    const previo = turnos[trabajo.clave];
    if (previo !== undefined && previo >= turno) continue;
    nuevos[trabajo.clave] = turno;
    if (previo !== undefined && ahora - turno <= TOLERANCIA_MIN * MIN) {
      arrancar.push({ trabajo, turno });
    }
  }
  return { arrancar, nuevos };
}

/** Workflows que cuentan para la tarjeta "GitHub Actions" del panel. */
const CRITICOS = new Set([
  'Sync SAP Catalog + Stock (Service Layer)',
  'Sync SAP to BigQuery',
  'Notify Waitlist New (VDE cargas)',
  'Send Rendiciones Aprobadas',
  'Deploy to GitHub Pages',
  'Test & Lint',
]);

/**
 * Resumen por workflow, con el formato que ya lee el panel (antes lo armaba
 * scripts/sync_gh_actions_status.py).
 * @param {any[]} runs del más nuevo al más viejo
 */
export function resumirWorkflows(runs) {
  /** @type {Record<string, any[]>} */
  const porNombre = {};
  for (const r of runs) {
    const nombre = r.name || 'unknown';
    if (!porNombre[nombre]) porNombre[nombre] = [];
    porNombre[nombre].push(r);
  }
  /** @type {Record<string, any>} */
  const workflows = {};
  for (const [nombre, lista] of Object.entries(porNombre)) {
    const u = lista[0];
    workflows[nombre] = {
      lastRunStatus: u.status || 'unknown',
      lastRunConclusion: u.conclusion || null,
      lastRunAt: u.created_at || '',
      lastRunUrl: u.html_url || '',
      lastRunNumber: u.run_number || 0,
      recentFailures: lista.slice(0, 20).filter((r) => r.conclusion === 'failure').length,
      isCritical: CRITICOS.has(nombre),
    };
  }
  return workflows;
}

/**
 * Última corrida terminada de cada trabajo, con el formato de la tabla
 * "Sincronizaciones". `updated_at` no sirve para la duración: GitHub lo cambia
 * horas después de terminar.
 * @param {any[]} runs del más nuevo al más viejo
 * @param {Record<string, number>} vistas id de la última corrida anotada
 */
export function estadosNuevos(runs, vistas) {
  /** @type {Record<string, any>} */
  const syncs = {};
  /** @type {Record<string, number>} */
  const ids = {};
  for (const { clave, workflow, titulo } of TRABAJOS) {
    const propias = runs.filter(
      (r) =>
        String(r.path || '').includes(`/${workflow}`) &&
        r.status === 'completed' &&
        (!titulo || r.display_title === titulo)
    );
    const ultima = propias[0];
    if (!ultima || vistas[clave] === ultima.id) continue;
    ids[clave] = ultima.id;
    const ok = ultima.conclusion === 'success';
    const buena = propias.find((r) => r.conclusion === 'success');
    syncs[clave] = {
      ultimaCorrida: ultima.run_started_at || ultima.created_at,
      ok,
      errores: 0,
      error: ok ? null : 'falló en GitHub',
      detalle: '',
      ...(buena ? { ultimaOk: buena.run_started_at || buena.created_at } : {}),
    };
  }
  return { syncs, ids };
}

/**
 * Días hasta que vence el permiso de GitHub. Si vence, no arranca nada.
 * @param {string | null} cabecera "2027-01-31 12:00:00 UTC" o "... -0300"
 * @param {number} ahora
 */
export function diasParaVencer(cabecera, ahora) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(cabecera || '');
  return m ? Math.floor((Date.parse(m[1]) - ahora) / DIA) : null;
}

/**
 * @param {{db: any, fetch: typeof fetch, githubToken: string, now?: () => number,
 *   log?: (m: string, x?: any) => void}} deps
 * @returns {Promise<import('./sync-status-core.js').ResultadoSync & {arrancados: string[]}>}
 */
export async function relojGithubCore(deps) {
  const ahora = (deps.now || Date.now)();
  const log = deps.log || (() => {});
  const ref = deps.db.doc(RELOJ_DOC);
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${deps.githubToken}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'app-vendedores-reloj',
  };

  // El turno se toma en una transacción antes de arrancar: si dos corridas se
  // pisan, una sola lo pide y no salen correos repetidos.
  const { arrancar, estado } = await deps.db.runTransaction(async (/** @type {any} */ tx) => {
    const previo = (await tx.get(ref)).data() || {};
    const d = decidirArranques(previo.turnos || {}, ahora);
    if (Object.keys(d.nuevos).length) tx.set(ref, { turnos: d.nuevos }, { merge: true });
    return { arrancar: d.arrancar, estado: previo };
  });

  /** @type {string[]} */
  const errores = [];
  /** @type {string[]} */
  const arrancados = [];
  for (const { trabajo, turno } of arrancar) {
    try {
      const r = await deps.fetch(`${API}/workflows/${trabajo.workflow}/dispatches`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref: 'main', inputs: trabajo.inputs || {} }),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) {
        // Rechazado: no arrancó. Se devuelve el turno para reintentar en la
        // próxima vuelta, hasta que venza la tolerancia.
        await ref.set({ turnos: { [trabajo.clave]: turno - 1 } }, { merge: true });
        throw new Error(`GitHub respondió ${r.status}`);
      }
      arrancados.push(trabajo.clave);
    } catch (e) {
      // Un corte sin respuesta no devuelve el turno: pudo haber arrancado.
      const msg = `${trabajo.clave}: ${/** @type {any} */ (e)?.message || e}`;
      errores.push(msg);
      log('[reloj-github] no arrancó', { error: limpiarTexto(msg) });
    }
  }

  /** @type {number | null} */
  let vence = null;
  try {
    /** @param {string} filtro */
    const leer = async (filtro) => {
      const r = await deps.fetch(`${API}/runs?per_page=100${filtro}`, {
        headers,
        signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) throw new Error(`GitHub respondió ${r.status}`);
      vence = diasParaVencer(r.headers.get('github-authentication-token-expiration'), ahora);
      return (await r.json()).workflow_runs || [];
    };
    // Las últimas 100 de todo el repo cubren un par de horas cuando hay
    // cambios en curso; los trabajos del reloj se leen aparte.
    const [runs, pedidas] = await Promise.all([leer(''), leer('&event=workflow_dispatch')]);

    const { syncs, ids } = estadosNuevos(pedidas, estado.vistas || {});
    const workflows = resumirWorkflows(runs);
    const firma = createHash('sha1')
      .update(JSON.stringify(Object.entries(workflows).sort()))
      .digest('hex');
    const resumenViejo = ahora - (estado.resumenMs || 0) >= REFRESCO_MS;
    const escribirResumen = firma !== estado.firma || resumenViejo;

    if (Object.keys(syncs).length) {
      await deps.db.doc(SYNC_STATUS_DOC).set({ syncs }, { merge: true });
    }
    if (escribirResumen) {
      const fallando = Object.values(workflows).filter(
        (w) => w.isCritical && w.lastRunConclusion === 'failure'
      ).length;
      await deps.db.doc(GH_STATUS_DOC).set({
        workflows,
        syncedAt: new Date(ahora).toISOString(),
        totalRunsRead: runs.length,
        totalFailingWorkflows: fallando,
        totalCriticalFailingWorkflows: fallando,
      });
    }
    if (Object.keys(ids).length || escribirResumen) {
      await ref.set(
        { vistas: ids, ...(escribirResumen ? { firma, resumenMs: ahora } : {}) },
        { merge: true }
      );
    }
  } catch (e) {
    errores.push(`lectura: ${/** @type {any} */ (e)?.message || e}`);
  }

  const porVencer = vence !== null && vence <= 30;
  return {
    ok: errores.length === 0,
    error: errores[0],
    errores: errores.length + (porVencer ? 1 : 0),
    detalle:
      (porVencer ? `el permiso de GitHub vence en ${vence} días · ` : '') +
      (arrancados.length ? `arrancó ${arrancados.length}` : 'nada pendiente'),
    arrancados,
  };
}
