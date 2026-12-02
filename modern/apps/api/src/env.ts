import { z } from 'zod';

/**
 * Validacion tipada de process.env con Zod.
 * Fail-fast al boot: si falta una env obligatoria, la app no arranca.
 *
 * NOTA: en el scaffold casi todo tiene default para que docker-compose
 * levante sin friccion. En staging/prod se quitan defaults de secretos.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: z.enum(['dev', 'test', 'staging', 'prod']).default('dev'),
  API_PORT: z.coerce.number().int().positive().default(8787),
  API_HOST: z.string().default('0.0.0.0'),
  API_CORS_ORIGIN: z.string().default('http://localhost:3000'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  POSTGRES_HOST: z.string().default('localhost'),
  POSTGRES_PORT: z.coerce.number().int().positive().default(5432),
  POSTGRES_DB: z.string().default('shimano_vendedores'),
  POSTGRES_USER: z.string().default('postgres'),
  POSTGRES_PASSWORD: z.string().default('change_me_local_only'),
  DATABASE_URL: z.string().optional(),

  /**
   * R24 P7 — Activa Kysely+PG real en las rutas Hono (clientes, productos,
   * vendedor). Default `false`: las rutas siguen cayendo al modo fixture del
   * repositorio dual. En dev local (pg levantado + seed) se habilita con
   * USE_PG=true para que la UI vea los 11.400 registros reales.
   *
   * Los tests unitarios no setean USE_PG, asi que siguen trabajando contra
   * fixtures (comportamiento previo intacto).
   */
  USE_PG: z
    .union([z.literal('true'), z.literal('false')])
    .optional()
    .default('false')
    .transform((v) => v === 'true'),

  // Auth: provider y secret.
  // - test: HS256 con shared secret. Solo dev/scaffold/tests.
  // - firebase: verifyIdToken via firebase-admin. Requiere credenciales GCP.
  //   NO activo en este scaffold (ver auth/jwt.ts verifyFirebaseIdToken).
  AUTH_PROVIDER: z.enum(['test', 'firebase']).default('test'),
  // Secret dummy local, >=32 chars. En prod: Secret Manager + AUTH_PROVIDER=firebase.
  AUTH_JWT_SECRET: z
    .string()
    .min(32)
    .default('dev-only-secret-nunca-usar-en-prod-xxxxxxxxxxxx'),

  // R11 §10: validacion server-side de issuer + audience.
  // En test-mode default a valores locales. En firebase-mode debe apuntar a
  // `https://securetoken.google.com/<project>` como ISSUER y <project> como AUD.
  AUTH_JWT_ISSUER: z.string().min(1).default('shimano-vendedores-local'),
  AUTH_JWT_AUDIENCE: z.string().min(1).default('shimano-vendedores-api'),
  // Rechazo si `iat` del token supera esta ventana (defense-in-depth frente a
  // tokens filtrados con expiry larga). R11 §10: "iat reasonable (<24h past)".
  AUTH_JWT_MAX_IAT_AGE_SEC: z.coerce.number().int().positive().default(86400),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(): Env {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error('[env] validacion de env fallo:', parsed.error.flatten().fieldErrors);
    throw new Error('Environment variables invalidas');
  }
  return parsed.data;
}

export const env = loadEnv();
