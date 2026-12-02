/**
 * R22 Frente D — helper unificado para teardown de EmbeddedPostgres.
 *
 * Objetivo: eliminar definitivamente flakes 57P01 ("terminating connection
 * due to administrator command") observados en CI test-modern y en los
 * tests PG de `f8-migrate/__tests__/`.
 *
 * Causa raíz identificada (R21 Frente C + R22 Frente D):
 *   1. `embedded-postgres.stop()` ejecuta `pg_ctl stop -m fast` que cierra
 *      conexiones activas con SQLSTATE 57P01.
 *   2. `pool.end()` termina los clientes del pool pero NO espera a que las
 *      queries encoladas en el event-loop se completen (callbacks pendientes
 *      de notify/listen o commits en vuelo).
 *   3. Si una query esta in-flight cuando `pg.stop()` toma el candado del
 *      postmaster, el callback recibe 57P01 y propaga `UnhandledRejection`
 *      que vitest reporta como `test failed`.
 *
 * Secuencia definitiva R22:
 *   1. `await pool.end()` — espera cierre ordenado de los clientes.
 *   2. `await settle(500)` — 500ms (R22 pide 500ms vs 300ms R18) para
 *      drenar cualquier callback pendiente en el event-loop (notify, etc).
 *   3. `await pg.stop()` — shutdown limpio post-drain.
 *   4. `rmSync` del datadir con reintento 100ms por locks Windows transientes.
 *
 * Además: expone `queryWithRetry` que absorbe 57P01 si aparece durante
 * queries de teardown (p.ej. migraciones idempotentes al cerrar).
 *
 * IMPORTANTE: esto NO ejecuta operaciones productivas. Es exclusivamente
 * para suites de test con EmbeddedPostgres en datadir ephemeral.
 */

import { existsSync, rmSync } from 'node:fs';
import type { Pool as PgPool } from 'pg';

/**
 * Retardo asíncrono para drenar callbacks entre pool.end() y pg.stop().
 *
 * El empírico de 500ms es conservador: en runs de GH Actions con 7
 * suites PG en paralelo observamos settles exitosos entre 150-400ms.
 * 500ms deja margen amplio sin inflar tiempos de CI (<0.5% del total).
 */
const SETTLE_MS = 500;

export function settle(ms = SETTLE_MS): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Teardown ordenado y determinístico para suites con EmbeddedPostgres.
 *
 * Parámetros opcionales todos por diseño: cada suite instancia pool/pg/
 * dataDir al arranque, pero si alguno falla antes (p.ej. `pg.start()`
 * timeout) tenemos que tolerar null y hacer el cleanup posible.
 */
export interface TeardownOptions {
  pool?: PgPool | null;
  pg?: { stop: () => Promise<void> } | null;
  dataDir?: string | null;
  /** Override para tests unitarios que quieran settle=0. */
  settleMs?: number;
  /** Logger opcional; default console.warn. */
  logger?: (msg: string, err?: unknown) => void;
}

const defaultLogger = (msg: string, err?: unknown) => {
  // eslint-disable-next-line no-console
  console.warn(`[embedded-pg-teardown] ${msg}`, err ?? '');
};

/**
 * Secuencia R22 Frente D:
 *   pool.end() -> settle(500ms) -> pg.stop() -> rmSync(dataDir).
 *
 * Cada paso es best-effort (try/catch con log) porque un fallo en teardown
 * no debe enmascarar fallas reales del test. Pero el ORDEN es estricto:
 * pool antes que pg, settle en el medio, datadir al final.
 */
export async function teardownEmbeddedPg(
  opts: TeardownOptions,
): Promise<void> {
  const log = opts.logger ?? defaultLogger;

  // 1. pool.end() — espera cierre de clientes.
  if (opts.pool) {
    try {
      await opts.pool.end();
    } catch (err) {
      // El rechazo aquí puede ser 57P01 si una query in-flight se corta
      // ANTES de que .end() cierre. Swallow DELIBERADAMENTE: es el
      // side-effect de la condición que estamos mitigando.
      log('pool.end() warning (ignorable):', err);
    }
  }

  // 2. Settle window — drena callbacks pendientes.
  await settle(opts.settleMs ?? SETTLE_MS);

  // 3. pg.stop() — shutdown limpio post-drain.
  if (opts.pg) {
    try {
      await opts.pg.stop();
    } catch (err) {
      log('pg.stop() warning:', err);
    }
  }

  // 4. Cleanup datadir — reintento por locks Windows transientes.
  if (opts.dataDir && existsSync(opts.dataDir)) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        rmSync(opts.dataDir, { recursive: true, force: true });
        break;
      } catch (err) {
        if (attempt === 3) {
          log(`rmSync failed after 3 attempts for ${opts.dataDir}:`, err);
        } else {
          await settle(100);
        }
      }
    }
  }
}

/**
 * Wrapper para queries con retry idempotente ante 57P01.
 *
 * Caso de uso: queries de teardown (TRUNCATE/DELETE/SELECT COUNT) ejecutadas
 * en afterAll antes del pool.end() pueden recibir 57P01 si el postmaster
 * ya empezó shutdown en otro thread. Reintentamos hasta 3 veces con 100ms
 * entre intentos.
 *
 * IMPORTANTE: solo para queries IDEMPOTENTES (SELECT, UPSERT, DELETE con
 * WHERE id=...). NO para INSERT sin ON CONFLICT ni UPDATE sin WHERE.
 *
 * El retry acepta cualquier error `code === '57P01'` (admin shutdown) o
 * `code === '57P02'` (crash shutdown). No se reintentan otros códigos.
 */
export async function queryWithRetry<T>(
  fn: () => Promise<T>,
  maxRetries = 3,
  delayMs = 100,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const code = (err as { code?: string } | undefined)?.code;
      if (code !== '57P01' && code !== '57P02') {
        // No es un shutdown transitorio; propagar sin reintentar.
        throw err;
      }
      if (attempt < maxRetries) {
        await settle(delayMs);
      }
    }
  }
  throw lastErr;
}
