// R23 Frente C — levanta PG embebido disposable en puerto configurable
// NO toca el PG staging. Datadir: C:/tmp-r23-pgdata (sin espacios, evita bug Windows initdb).
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
// IMPORTANT: path SIN ESPACIOS. embedded-postgres initdb Windows falla con "APP VENDEDORES".
const DATA_DIR = process.env.R23_DATA_DIR ?? 'C:/tmp-r23-pgdata';
const LOG_FILE = join(__dirname, '..', 'pg-local-r23.log');
const PID_FILE = join(__dirname, '..', 'pg-local-r23.pid');

const PORT = Number(process.env.R23_PG_PORT ?? 5435);
const USER = 'postgres';
const PASSWORD = 'r23_disposable_only';
const DB_NAME = 'shimano_r23_test';
const EMBEDDED_PG_VERSION = '16.16.0-beta.19';
const INITDB_FLAGS = ['--encoding=UTF8', '--locale=C', '--lc-ctype=C'];

function resolveBinDir() {
  const candidates = [
    join(__dirname, '..', '..', '..', 'node_modules', '.pnpm',
      `@embedded-postgres+windows-x64@${EMBEDDED_PG_VERSION}`,
      'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin'),
    join(__dirname, '..', '..', '..', 'node_modules',
      '@embedded-postgres', 'windows-x64', 'native', 'bin'),
  ];
  for (const c of candidates) if (existsSync(join(c, 'pg_ctl.exe'))) return c;
  throw new Error('pg_ctl.exe no encontrado');
}

async function initIfNeeded() {
  if (existsSync(join(DATA_DIR, 'PG_VERSION'))) {
    console.log('[r23] datadir existente, reuse.');
    return;
  }
  console.log('[r23] initdb en', DATA_DIR);
  const pg = new EmbeddedPostgres({
    databaseDir: DATA_DIR,
    user: USER, password: PASSWORD,
    port: PORT, persistent: true, initdbFlags: INITDB_FLAGS,
  });
  await pg.initialise();
  await pg.start();
  try { await pg.createDatabase(DB_NAME); } catch (e) {
    if (!/already exists/i.test(e.message)) throw e;
  }
  await pg.stop();
  console.log('[r23] bootstrap OK');
}

async function start() {
  await initIfNeeded();
  const binDir = resolveBinDir();
  const env = { ...process.env };
  const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathKey] = `${binDir};${env[pathKey] ?? ''}`;
  console.log('[r23] launching postgres.exe on 127.0.0.1:' + PORT);
  const proc = spawn(join(binDir, 'postgres.exe'), ['-D', DATA_DIR, '-p', String(PORT)], {
    env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  writeFileSync(PID_FILE, String(proc.pid));
  let ready = false;
  const onData = (data) => {
    const txt = data.toString();
    try { writeFileSync(LOG_FILE, txt, { flag: 'a' }); } catch { /* ignore */ }
    if (!ready && /ready to accept connections/i.test(txt)) {
      ready = true;
      console.log('[r23] READY postgres://postgres:r23_disposable_only@127.0.0.1:' + PORT + '/shimano_r23_test');
    }
  };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);
  proc.on('exit', (c, s) => { console.log('[r23] exited', c, s); process.exit(c ?? 0); });
  const shutdown = () => { console.log('[r23] SIGTERM'); proc.kill('SIGTERM'); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  await new Promise(() => {});
}

start().catch(e => { console.error('[r23] START FAILED', e); process.exit(1); });
