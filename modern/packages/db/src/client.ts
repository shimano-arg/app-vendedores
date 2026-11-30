import { Kysely, PostgresDialect } from 'kysely';
import { Pool, type PoolConfig } from 'pg';
import type { Database } from './schema.js';

/**
 * Factory de cliente Kysely + pg Pool.
 * Expone solo tipos. El caller decide cuando llamar destroy().
 *
 * En Cloud Run (singleton por instancia), llamar una vez al boot.
 * En tests, crear uno por suite y destruir en afterAll.
 */

export interface CreateDbOptions {
  readonly connectionString?: string;
  readonly host?: string;
  readonly port?: number;
  readonly database?: string;
  readonly user?: string;
  readonly password?: string;
  readonly max?: number;
  readonly ssl?: PoolConfig['ssl'];
}

export function createDb(opts: CreateDbOptions = {}): Kysely<Database> {
  const poolConfig: PoolConfig = opts.connectionString
    ? { connectionString: opts.connectionString, max: opts.max ?? 10, ssl: opts.ssl }
    : {
        host: opts.host ?? process.env.POSTGRES_HOST ?? 'localhost',
        port: opts.port ?? Number(process.env.POSTGRES_PORT ?? 5432),
        database: opts.database ?? process.env.POSTGRES_DB ?? 'shimano_vendedores',
        user: opts.user ?? process.env.POSTGRES_USER ?? 'postgres',
        password:
          opts.password ?? process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
        max: opts.max ?? 10,
        ssl: opts.ssl,
      };

  const pool = new Pool(poolConfig);
  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool }),
  });
}
