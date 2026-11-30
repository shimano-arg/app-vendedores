/**
 * pg-local.ts — Postgres embebido user-space (sin admin, sin Docker).
 *
 * Alternativa a docker-compose cuando Docker Desktop no esta instalado
 * (bloqueo R10 S8: no se puede correr instalador privilegiado).
 *
 * Usa `embedded-postgres` para initdb + createDatabase (solo primer boot)
 * y luego mantiene el daemon vivo via ciclo de espera (await never-resolving)
 * para que el postmaster NO pierda su env/session Windows, evitando el
 * exception 0xC0000142 (DLL init failed) al forkear client backends.
 *
 * Uso:
 *   pnpm --filter @shimano/db run pg:start    # bloquea hasta Ctrl+C
 *   # en otra terminal:
 *   pnpm --filter @shimano/db run migrate     # aplica 001/002/003.sql
 *   # luego al terminar: Ctrl+C sobre pg:start (dispara shutdown limpio)
 *
 * Para dev loop background (sin ocupar terminal), usar pg:start:bg
 * que lanza `postgres.exe` en un nuevo process group con `detached:true`.
 *
 * El datadir vive en packages/db/.pgdata/ (gitignored).
 *
 * NO usar en staging/prod. Alli va Cloud SQL (ver infra/terraform).
 */
import EmbeddedPostgres from 'embedded-postgres';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const DATA_DIR = join(__dirname, '..', '.pgdata');
const LOG_FILE = join(__dirname, '..', 'pg-local.log');
const PID_FILE = join(__dirname, '..', 'pg-local.pid');
const PORT = Number(process.env.POSTGRES_PORT ?? 5432);
const USER = process.env.POSTGRES_USER ?? 'postgres';
const PASSWORD = process.env.POSTGRES_PASSWORD ?? 'change_me_local_only';
const DB_NAME = process.env.POSTGRES_DB ?? 'shimano_vendedores';

function resolveBinDirSync(): string {
  const candidates = [
    join(__dirname, '..', 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin'),
    join(__dirname, '..', '..', '..', 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin'),
    join(
      __dirname,
      '..',
      '..',
      '..',
      'node_modules',
      '.pnpm',
      '@embedded-postgres+windows-x64@19.0.0-beta.20',
      'node_modules',
      '@embedded-postgres',
      'windows-x64',
      'native',
      'bin',
    ),
  ];
  for (const c of candidates) {
    if (existsSync(join(c, 'pg_ctl.exe'))) return c;
  }
  throw new Error(
    `No se encontro pg_ctl.exe. Verifica que @embedded-postgres/windows-x64 este instalado.`,
  );
}

function childEnv(): NodeJS.ProcessEnv {
  // Para que postgres.exe encuentre sus DLLs (libpq, libcrypto, icu, etc.)
  // el bin/ debe estar en PATH del child y de sus forks.
  const binDir = resolveBinDirSync();
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = `${binDir};${env[pathKey] ?? ''}`;
  return env;
}

async function initialiseIfNeeded(): Promise<boolean> {
  const firstBoot = !existsSync(join(DATA_DIR, 'PG_VERSION'));
  if (!firstBoot) return false;
  console.log(`[pg-local] initialising cluster at ${DATA_DIR} ...`);
  const pg = new EmbeddedPostgres({
    databaseDir: DATA_DIR,
    user: USER,
    password: PASSWORD,
    port: PORT,
    persistent: true,
  });
  await pg.initialise();
  console.log(`[pg-local] bootstrap start (para crear DB "${DB_NAME}") ...`);
  await pg.start();
  try {
    await pg.createDatabase(DB_NAME);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/already exists/i.test(msg)) throw err;
  }
  await pg.stop();
  console.log(`[pg-local] bootstrap stop OK.`);
  return true;
}

async function startForeground(): Promise<void> {
  const wasInitialised = await initialiseIfNeeded();
  const binDir = resolveBinDirSync();
  const postgresExe = join(binDir, 'postgres.exe');
  // Arranque en foreground: el postmaster hereda stdio + env del parent Node.
  // Mientras parent viva, los child backends heredan tambien PATH -> DLLs OK.
  console.log(`[pg-local] starting postgres.exe foreground on 127.0.0.1:${PORT} ...`);
  const proc = spawn(postgresExe, ['-D', DATA_DIR, '-p', String(PORT)], {
    env: childEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  writeFileSync(PID_FILE, String(proc.pid));

  let ready = false;
  const onData = (data: Buffer) => {
    const text = data.toString();
    // Append to log
    try {
      writeFileSync(LOG_FILE, text, { flag: 'a' });
    } catch {
      /* ignore */
    }
    if (!ready && /ready to accept connections/i.test(text)) {
      ready = true;
      console.log(`[pg-local] READY. connection string:`);
      console.log(`  postgres://${USER}:${PASSWORD}@127.0.0.1:${PORT}/${DB_NAME}`);
      if (wasInitialised) {
        console.log(`[pg-local] (primer boot — correr migrate en otra terminal)`);
      }
      console.log(`[pg-local] log: ${LOG_FILE}`);
      console.log(`[pg-local] Ctrl+C para shutdown limpio.`);
    }
  };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);

  proc.on('exit', (code, signal) => {
    console.log(`[pg-local] postgres exited code=${code} signal=${signal}`);
    process.exit(code ?? 0);
  });

  const shutdown = () => {
    console.log('\n[pg-local] shutting down postgres (SIGTERM)...');
    proc.kill('SIGTERM');
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGHUP', shutdown);

  // Keep process alive until proc exits.
  await new Promise<void>(() => {
    /* never resolves — exit handler calls process.exit */
  });
}

export async function stop(): Promise<void> {
  if (!existsSync(join(DATA_DIR, 'PG_VERSION'))) {
    console.log('[pg-local] no pgdata, nothing to stop.');
    return;
  }
  const pgCtl = join(resolveBinDirSync(), 'pg_ctl.exe');
  const res = spawnSync(pgCtl, ['-D', DATA_DIR, '-m', 'fast', 'stop'], {
    encoding: 'utf8',
    stdio: 'inherit',
    env: childEnv(),
  });
  if (res.status === 0) {
    console.log('[pg-local] stopped.');
  } else {
    console.log('[pg-local] stop failed or not running (status=' + res.status + ').');
  }
}

// CLI
const cmd = process.argv[2];
if (cmd === 'start') {
  startForeground().catch((err) => {
    console.error('[pg-local] start FAILED', err);
    process.exit(1);
  });
} else if (cmd === 'stop') {
  stop().catch((err) => {
    console.error('[pg-local] stop FAILED', err);
    process.exit(1);
  });
} else if (cmd) {
  console.error(`[pg-local] unknown command: ${cmd}. Use "start" or "stop".`);
  process.exit(2);
}
