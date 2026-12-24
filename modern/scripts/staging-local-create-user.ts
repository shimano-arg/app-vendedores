/**
 * staging-local-create-user.ts — Crea un usuario sintetico (propietario) en
 * el Firebase Auth Emulator local + fila en tabla `users` de PG.
 *
 * Disenado SOLO para staging local. NO usar en prod.
 *
 * Flow:
 *   1. Verifica que FIREBASE_AUTH_EMULATOR_HOST este seteado.
 *   2. POST al emulator signUp (crea user con email/password).
 *   3. POST al emulator accounts:update (custom claims role + vendorKey).
 *   4. POST al emulator signInWithPassword (genera idToken).
 *   5. INSERT en tabla users (role, email, display_name).
 *   6. Imprime UNA SOLA VEZ email, password, idToken + curl de prueba.
 *
 * NO almacena el password en disco. Solo stdout una vez.
 */

import { Pool } from 'pg';
import { randomBytes } from 'node:crypto';

const DEFAULT_PROJECT = 'shimano-vendedores-local-demo';

interface Args {
  readonly role: 'admin' | 'vendedor' | 'reader' | 'vde';
  readonly email: string;
  readonly vendorKey: string | null;
}

function parseArgs(): Args {
  const argv = process.argv.slice(2);
  const get = (k: string): string | null => {
    const i = argv.findIndex((a) => a === `--${k}` || a.startsWith(`--${k}=`));
    if (i === -1) return null;
    const match = /^--[^=]+=(.+)$/.exec(argv[i]!);
    if (match) return match[1] ?? null;
    return argv[i + 1] ?? null;
  };
  const role = (get('role') ?? 'admin') as Args['role'];
  if (!['admin', 'vendedor', 'reader', 'vde'].includes(role)) {
    throw new Error(`role invalido: ${role}`);
  }
  const ts = Date.now();
  const email = get('email') ?? `mariano-staging+${ts}@test.local`;
  const vendorKey = get('vendor-key');
  return {
    role,
    email,
    vendorKey:
      role === 'vendedor' || role === 'vde' ? vendorKey ?? 'synth-vdi-01' : null,
  };
}

function genPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(32);
  let out = '';
  for (let i = 0; i < 32; i += 1) {
    out += chars[bytes[i]! % chars.length];
  }
  return out;
}

async function emulatorFetch(
  pathAfterHost: string,
  body: Record<string, unknown>,
  admin = false,
): Promise<Record<string, unknown>> {
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (!host) throw new Error('FIREBASE_AUTH_EMULATOR_HOST not set');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  // El Firebase Auth Emulator acepta Authorization: Bearer owner para endpoints
  // admin como /projects/{id}/accounts:update.
  if (admin) headers['Authorization'] = 'Bearer owner';
  const res = await fetch(`http://${host}${pathAfterHost}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`emulator ${pathAfterHost} HTTP ${res.status}: ${JSON.stringify(parsed)}`);
  }
  return parsed as Record<string, unknown>;
}

async function signUp(email: string, password: string): Promise<string> {
  const result = await emulatorFetch(
    `/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key`,
    { email, password, returnSecureToken: true },
  );
  const localId = result.localId;
  if (typeof localId !== 'string') {
    throw new Error(`signUp missing localId: ${JSON.stringify(result)}`);
  }
  return localId;
}

async function setCustomClaims(
  localId: string,
  claims: { role: string; vendorKey: string | null; displayName?: string },
): Promise<void> {
  const customAttributes = JSON.stringify({
    role: claims.role,
    vendorKey: claims.vendorKey,
  });
  const projectId = process.env.GCLOUD_PROJECT ?? DEFAULT_PROJECT;
  await emulatorFetch(
    `/identitytoolkit.googleapis.com/v1/projects/${projectId}/accounts:update`,
    {
      localId,
      customAttributes,
      ...(claims.displayName ? { displayName: claims.displayName } : {}),
    },
    true, // admin
  );
}

async function signIn(
  email: string,
  password: string,
): Promise<{ idToken: string; refreshToken: string }> {
  const result = await emulatorFetch(
    `/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
    { email, password, returnSecureToken: true },
  );
  const idToken = result.idToken;
  const refreshToken = result.refreshToken;
  if (typeof idToken !== 'string' || typeof refreshToken !== 'string') {
    throw new Error(`signIn missing tokens: ${JSON.stringify(result)}`);
  }
  return { idToken, refreshToken };
}

async function upsertUserRow(args: Args, localId: string): Promise<void> {
  const pool = new Pool({
    host: process.env.POSTGRES_HOST ?? '127.0.0.1',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    database: process.env.POSTGRES_DB ?? 'shimano_vendedores',
    user: process.env.POSTGRES_USER ?? 'postgres',
    password: process.env.POSTGRES_PASSWORD ?? 'change_me_local_only',
  });
  try {
    await pool.query(
      `INSERT INTO users (uid, email, display_name, role, vendor_key, active)
       VALUES ($1, $2, $3, $4, $5, TRUE)
       ON CONFLICT (uid) DO UPDATE
         SET email = EXCLUDED.email,
             display_name = EXCLUDED.display_name,
             role = EXCLUDED.role,
             vendor_key = EXCLUDED.vendor_key,
             active = TRUE;`,
      [localId, args.email, `Staging local - ${args.role}`, args.role, args.vendorKey],
    );
  } finally {
    await pool.end();
  }
}

function printBanner(
  args: Args,
  password: string,
  idToken: string,
  localId: string,
  apiBase: string,
): void {
  const line = '='.repeat(72);
  const log = (s: string): void => {
    // eslint-disable-next-line no-console
    console.log(s);
  };
  log(line);
  log('  STAGING LOCAL - USUARIO CREADO (NO usar en prod)');
  log(line);
  log(`  email      : ${args.email}`);
  log(`  password   : ${password}`);
  log('  (Password se muestra UNA SOLA VEZ. No se persiste en disco.)');
  log(`  role       : ${args.role}`);
  log(`  vendorKey  : ${args.vendorKey ?? '(null)'}`);
  log(`  localId    : ${localId}`);
  log(`  idToken    : ${idToken}`);
  log('');
  log('  Probar contra /api/me:');
  log(`    curl -s -H "Authorization: Bearer ${idToken}" ${apiBase}/api/me`);
  log('');
  log(`  Login UI   : ${process.env.NEXT_PUBLIC_WEB_URL ?? 'http://localhost:3000'}`);
  log(line);
}

async function main(): Promise<void> {
  const args = parseArgs();
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error(
      'FIREBASE_AUTH_EMULATOR_HOST no seteado. Arrancar staging-local-start primero.',
    );
  }
  const password = genPassword();
  const localId = await signUp(args.email, password);
  await setCustomClaims(localId, {
    role: args.role,
    vendorKey: args.vendorKey,
    displayName: `Staging local - ${args.role}`,
  });
  const { idToken } = await signIn(args.email, password);
  await upsertUserRow(args, localId);

  const apiBase = process.env.API_BASE_URL ?? 'http://localhost:3001';
  printBanner(args, password, idToken, localId, apiBase);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(
    JSON.stringify({ level: 'error', msg: 'create_user_failed', err: String(err) }),
  );
  process.exit(1);
});
