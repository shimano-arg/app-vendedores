#!/usr/bin/env node
// staging-local-launcher.mjs - Cross-platform dispatcher R19 Frente A.
//
// pnpm staging:local         -> start
// pnpm staging:local:stop    -> stop
// pnpm staging:local:reset   -> stop + wipe .pgdata + start
//
// En Windows ejecuta el .ps1 via powershell.exe -ExecutionPolicy Bypass.
// En POSIX ejecuta el .sh via bash.
//
// Alternativa funcional a Docker Compose (requisito R19 §7).

import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PACKAGES_DB_PGDATA = join(__dirname, '..', 'packages', 'db', '.pgdata');

const action = process.argv[2] ?? 'start';
const isWindows = process.platform === 'win32';

function run(cmd, args) {
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    env: process.env,
    shell: false,
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function runStart() {
  if (isWindows) {
    const ps1 = join(__dirname, 'staging-local-start.ps1');
    run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1]);
  } else {
    const sh = join(__dirname, 'staging-local-start.sh');
    run('bash', [sh]);
  }
}

function runStop() {
  if (isWindows) {
    const ps1 = join(__dirname, 'staging-local-stop.ps1');
    run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1]);
  } else {
    const sh = join(__dirname, 'staging-local-stop.sh');
    run('bash', [sh]);
  }
}

function runReset() {
  console.log('[staging-local] reset: apagando...');
  // stop no debe fallar si no hay pids
  const stopRes = spawnSync(
    isWindows ? 'powershell.exe' : 'bash',
    isWindows
      ? [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          join(__dirname, 'staging-local-stop.ps1'),
        ]
      : [join(__dirname, 'staging-local-stop.sh')],
    { stdio: 'inherit' },
  );
  if (stopRes.status && stopRes.status !== 0) {
    console.log('[staging-local] stop devolvio no-zero; continuando con wipe.');
  }
  if (existsSync(PACKAGES_DB_PGDATA)) {
    console.log(`[staging-local] wiping ${PACKAGES_DB_PGDATA}...`);
    rmSync(PACKAGES_DB_PGDATA, { recursive: true, force: true });
  } else {
    console.log('[staging-local] .pgdata no existe, nada que wipear.');
  }
  console.log('[staging-local] arrancando limpio...');
  runStart();
}

switch (action) {
  case 'start':
    runStart();
    break;
  case 'stop':
    runStop();
    break;
  case 'reset':
    runReset();
    break;
  default:
    console.error(`[staging-local] accion desconocida: ${action}`);
    console.error('    Use: start | stop | reset');
    process.exit(2);
}
