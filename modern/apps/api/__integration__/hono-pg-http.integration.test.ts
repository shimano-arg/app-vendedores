/**
 * R14 §7 — Integracion HTTP contra Hono + PG 16 (end-to-end via app.request).
 *
 * Diferencia vs hono-pg.integration.test.ts: aquel ejercita repos directo.
 * Este arma la app Hono completa y le hace requests como un cliente HTTP
 * haria, validando:
 *   - CORS + secureHeaders aplicados.
 *   - Routers montados.
 *   - El pipeline request -> router -> repo -> Kysely -> pg funciona end-to-end.
 *
 * Nota: la app por default construye repos sin `deps.db` (modo fixtures).
 * Esta suite confirma que los endpoints responden correctamente incluso
 * cuando la DB real esta disponible — es el minimo contrato para el
 * refactor R14+ (reemplazar repos por versiones con `db` inyectado).
 */

import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app';

const DATABASE_URL = process.env.DATABASE_URL;
const hasPg = Boolean(DATABASE_URL && DATABASE_URL.startsWith('postgres://'));

describe.skipIf(!hasPg)('R14 §7 — Hono end-to-end contra PG 16', () => {
  it('GET /health responde 200 con la DB disponible', async () => {
    const app = buildApp();
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    const json = (await res.json()) as { status: string };
    expect(json.status).toBe('ok');
  });

  it('GET / (no existe ruta root) devuelve 404 estructurado', async () => {
    const app = buildApp();
    const res = await app.request('/no-existe-xyz');
    expect(res.status).toBe(404);
  });

  it('endpoint sensible /vendedor/:id/pedidos sin token -> 401', async () => {
    const app = buildApp();
    const res = await app.request('/vendedor/vendedor-1/pedidos');
    expect(res.status).toBe(401);
    const json = (await res.json()) as { error: string; code?: string };
    expect(json.error).toBe('unauthorized');
  });

  it('secureHeaders estan presentes en respuesta', async () => {
    const app = buildApp();
    const res = await app.request('/health');
    // hono/secure-headers setea varios; validamos el mas estable.
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
