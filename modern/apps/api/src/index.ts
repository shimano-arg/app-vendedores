import { serve } from '@hono/node-server';
import pg from 'pg';
import { buildApp } from './app.js';
import { env } from './env.js';

/**
 * R23 §6.3 — PG-5 runtime fix: parsea BIGINT (OID 20, int8) como number.
 * Sin esto, node-postgres devuelve string para int8 por defecto. En este
 * servicio, `sap_doc_num` (BIGINT) debe llegar como number al worker +
 * adapter para match con el shape declarado en SapOutboxRecord.sapDocNum.
 * DocNum SAP << 2^31, seguro usar parseInt sin perder precision.
 *
 * Aplicado solo en el entrypoint de @shimano/api (NO en @shimano/db) para
 * evitar side-effects globales en otros consumidores del paquete db.
 * Antes solo estaba en el test (sap-9-scenarios-pg.behavior.test.ts:40).
 */
pg.types.setTypeParser(20, (v: string) => parseInt(v, 10));

const app = buildApp();

serve(
  {
    fetch: app.fetch,
    port: env.API_PORT,
    hostname: env.API_HOST,
  },
  (info) => {
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        level: 'info',
        msg: 'api_started',
        env: env.APP_ENV,
        host: info.address,
        port: info.port,
      }),
    );
  },
);
