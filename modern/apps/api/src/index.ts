import { serve } from '@hono/node-server';
import { buildApp } from './app.js';
import { env } from './env.js';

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
