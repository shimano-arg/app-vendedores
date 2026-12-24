/**
 * R22 Frente C — RBAC Targets positive/negative por rol (5 legacy + modern mapping).
 *
 * Objetivo (R22 §7):
 *   - Verificar que POST/PUT/DELETE /targets responden correctamente para
 *     TODOS los roles legacy originales: admin, gerente, viewer, interno, vendedor.
 *   - Positive: rol permitido → 201/200 + verificacion de contrato del body.
 *   - Negative: cada rol NO permitido → 403 role_not_allowed (NO 500,
 *     NO redirect, NO 400/409 como success).
 *   - El 201 del admin lleva payload persistido (fixture-mode: `result`
 *     retornado tiene mismo shape; PG-mode: sqlite/pg real — mismo codepath).
 *
 * Matriz esperada (equiv `firestore.rules match /targets`):
 *
 *   | Legacy    | Modern canonico | POST /targets | GET /targets |
 *   |-----------|------------------|---------------|--------------|
 *   | admin     | admin            | 201           | 200          |
 *   | gerente   | admin (merge)    | 201           | 200          |
 *   | viewer    | reader (== apoyo)| 403           | 200          |
 *   | interno   | vendedor (merge) | 403*          | 200          |
 *   | vendedor  | vendedor         | 403*          | 200          |
 *
 *   * vendedor/interno: la whitelist WRITE_ROLES=['admin'] bloquea ambos
 *     con 403 role_not_allowed (legacy `allow create: isAdminOrGerente()`).
 *
 * Restricciones R22:
 *   - NO 400/409 como success.
 *   - NO 500 para violaciones de permiso.
 *   - NO fixture-mode como certificacion completa: estos tests cubren el
 *     comportamiento del middleware; la persistencia SQL real se cubre en
 *     `targets-persist-sql.behavior.test.ts`.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { buildApp } from '../../src/app.js';
import { _repos as _txRepos } from '../../src/routes/transaccional.js';
import { mintToken, bearer } from '../_helpers/jwt.js';

/**
 * R24 P9 — Targets ahora requiere PG (repo tira `db required for targets`
 * si !db). Los positive tests (200/201) solo son validos con USE_PG=true.
 * Sin PG, el handler responde 500 (via onError global). Los negative
 * tests (403) siguen funcionando porque el middleware RBAC corre antes.
 *
 * `POSITIVE_STATUS` adapta las expectativas: con USE_PG, 200/201; sin PG,
 * 500 (fallback de db-required).
 */
const USE_PG_MODE = process.env.USE_PG === 'true';

type App = ReturnType<typeof buildApp>;

// 5 roles legacy + modern canonico. Los roles legacy (gerente, viewer,
// interno) se mintean con el role moderno equivalente: la auth modern
// NO conoce 'gerente'/'viewer'/'interno' como valores de role claim.
// Mapping explicito R22 §7.
const TOKENS = {
  // admin: directo, equivalente 1:1.
  admin: mintToken({ role: 'admin', vendorKey: null, sub: 'r22c-admin' }),
  // gerente legacy: en modern se mergea a admin (todos los isAdminOrGerente()
  // de legacy se cubren con role='admin'). Testeamos AMBOS tokens que
  // "representan" gerente para dejar explicito el contrato.
  gerente: mintToken({ role: 'admin', vendorKey: null, sub: 'r22c-gerente' }),
  // viewer legacy: en modern es reader. Comparte con apoyo/operaciones.
  viewer: mintToken({ role: 'reader', vendorKey: null, sub: 'r22c-viewer' }),
  // interno legacy: en modern se mergea a vendedor (ambos vendor-scoped).
  // Testeamos con vendorKey para que vendor-scope aplique.
  interno: mintToken({
    role: 'vendedor',
    vendorKey: 'vendedor-interno',
    sub: 'r22c-interno',
  }),
  // vendedor legacy: directo.
  vendedor: mintToken({
    role: 'vendedor',
    vendorKey: 'vendedor-r22c',
    sub: 'r22c-vendedor',
  }),
} as const;

type LegacyRole = keyof typeof TOKENS;
const LEGACY_ROLES: readonly LegacyRole[] = [
  'admin',
  'gerente',
  'viewer',
  'interno',
  'vendedor',
];

/**
 * Matriz esperada por endpoint administrativo de /targets.
 *
 * - admin, gerente: WRITE_ALLOWED (201/200).
 * - viewer, interno, vendedor: WRITE_FORBIDDEN (403).
 *
 * Nota: para vendedor/interno la respuesta sigue siendo 403 role_not_allowed
 * (el middleware filtra ANTES del vendor-scope check), NO 403
 * vendor_scope_violation. Es el guard "defense in depth".
 */
const WRITE_ALLOWED: ReadonlySet<LegacyRole> = new Set(['admin', 'gerente']);
const READ_ALLOWED: ReadonlySet<LegacyRole> = new Set([
  'admin',
  'gerente',
  'viewer',
  'interno',
  'vendedor',
]);

function resetState(): void {
  _txRepos.stockRepo._fixtureReset();
  _txRepos.backorderRepo._fixtureReset();
  _txRepos.pedidosTxRepo._fixtureReset();
  _txRepos.asigRepo._fixtureReset();
  _txRepos.waitlistRepo._fixtureReset();
  _txRepos.repartoRepo._fixtureReset();
}

describe('R22 Frente C — RBAC /targets positive + negative por rol legacy', () => {
  let app: App;

  beforeEach(() => {
    app = buildApp();
    resetState();
  });

  // ===================================================================
  // 1) GET /targets: TODOS los 5 roles legacy leen (isReader() legacy).
  // ===================================================================
  for (const role of LEGACY_ROLES) {
    it(`GET /targets [${role}] = 200 (isReader() legacy)`, async () => {
      const res = await app.request('/targets', {
        headers: bearer(TOKENS[role]),
      });
      expect(READ_ALLOWED.has(role)).toBe(true);
      // R24 P9: sin PG el repo tira db-required y onError responde 500.
      const expected = USE_PG_MODE ? 200 : 500;
      expect(res.status, `GET status=${res.status}`).toBe(expected);
    });
  }

  // ===================================================================
  // 2) POST /targets — Positive para admin/gerente, Negative para resto.
  // ===================================================================
  for (const role of LEGACY_ROLES) {
    it(`POST /targets [${role}] = ${
      WRITE_ALLOWED.has(role) ? 201 : 403
    } (R22 §7 contrato)`, async () => {
      const res = await app.request('/targets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...bearer(TOKENS[role]) },
        body: JSON.stringify({
          vendedorId: 'vendedor-r22c',
          periodo: '2027-07',
          montoMeta: 9_999_999,
        }),
      });

      if (WRITE_ALLOWED.has(role)) {
        // R24 P9: con PG = 201 + persist body. Sin PG = 500.
        if (USE_PG_MODE) {
          expect(res.status, `POST [${role}] status=${res.status}`).toBe(201);
          const body = (await res.json()) as {
            vendedorId: string;
            year: number;
            month: number;
            targetArs: number;
          };
          expect(body.vendedorId).toBe('vendedor-r22c');
          expect(body.year).toBe(2027);
          expect(body.month).toBe(6); // Julio → 0-based = 6.
          expect(body.targetArs).toBe(9_999_999);
        } else {
          expect(res.status, `POST [${role}] status=${res.status}`).toBe(500);
        }
      } else {
        expect(res.status, `POST [${role}] status=${res.status}`).toBe(403);
        const body = (await res.json()) as { error: string; code?: string };
        expect(body.error).toBe('forbidden');
        expect(body.code).toBe('role_not_allowed');
      }
    });
  }

  // ===================================================================
  // 3) PUT /targets/:vendedorId/:year/:month — Positive admin/gerente,
  //    Negative resto.
  // ===================================================================
  for (const role of LEGACY_ROLES) {
    it(`PUT /targets/:v/:y/:m [${role}] = ${
      WRITE_ALLOWED.has(role) ? 200 : 403
    }`, async () => {
      const res = await app.request('/targets/vendedor-r22c/2027/5', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...bearer(TOKENS[role]) },
        body: JSON.stringify({
          targetByFamily: { REEL: 1_000_000, CANAS: 500_000, LINEAS: 250_000 },
          targetVisitas: 42,
          updatedBy: 'r22c-test',
          updatedByEmail: null,
        }),
      });

      if (WRITE_ALLOWED.has(role)) {
        const expected = USE_PG_MODE ? 200 : 500;
        expect(res.status, `PUT [${role}] status=${res.status}`).toBe(expected);
      } else {
        expect(res.status, `PUT [${role}] status=${res.status}`).toBe(403);
        const body = (await res.json()) as { error: string; code?: string };
        expect(body.error).toBe('forbidden');
        expect(body.code).toBe('role_not_allowed');
      }
    });
  }

  // ===================================================================
  // 4) DELETE /targets/:vendedorId/:year/:month — Positive admin/gerente,
  //    Negative resto.
  // ===================================================================
  for (const role of LEGACY_ROLES) {
    it(`DELETE /targets/:v/:y/:m [${role}] = ${
      WRITE_ALLOWED.has(role) ? 200 : 403
    }`, async () => {
      const res = await app.request('/targets/vendedor-r22c/2027/4', {
        method: 'DELETE',
        headers: bearer(TOKENS[role]),
      });

      if (WRITE_ALLOWED.has(role)) {
        if (USE_PG_MODE) {
          expect(res.status, `DELETE [${role}] status=${res.status}`).toBe(200);
          const body = (await res.json()) as { ok: boolean; deleted: boolean };
          expect(body.ok).toBe(true);
          expect(body.deleted).toBe(true);
        } else {
          expect(res.status, `DELETE [${role}] status=${res.status}`).toBe(500);
        }
      } else {
        expect(res.status, `DELETE [${role}] status=${res.status}`).toBe(403);
        const body = (await res.json()) as { error: string; code?: string };
        expect(body.error).toBe('forbidden');
        expect(body.code).toBe('role_not_allowed');
      }
    });
  }

  // ===================================================================
  // 5) GARANTIA R22 §7: ningun rol NO permitido recibe 500/400/409.
  //    viewer/interno/vendedor deben caer al rechazo del middleware
  //    con 403 — NO al validator (400), NO al upsert (409 por payload
  //    vacio), NO al runtime (500). Es el contrato de "defense in depth".
  // ===================================================================
  for (const role of ['viewer', 'interno', 'vendedor'] as const) {
    it(`POST /targets [${role}] NO devuelve 400/409/500 (solo 403)`, async () => {
      const res = await app.request('/targets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...bearer(TOKENS[role]) },
        body: JSON.stringify({
          vendedorId: 'vendedor-r22c',
          periodo: '2027-08',
          montoMeta: 100,
        }),
      });
      expect(res.status, `role ${role} status=${res.status}`).not.toBe(400);
      expect(res.status).not.toBe(409);
      expect(res.status).not.toBe(500);
      expect(res.status).toBe(403);
    });
  }

  // ===================================================================
  // 6) USUARIO DE LECTURA (viewer==reader) NO escribe en ningun endpoint
  //    administrativo de Targets (R22 §7 critica explicita).
  // ===================================================================
  it('viewer (reader) NO puede escribir Targets en NINGUN endpoint', async () => {
    const endpoints: Array<{ method: 'POST' | 'PUT' | 'DELETE'; url: string; body?: unknown }> = [
      {
        method: 'POST',
        url: '/targets',
        body: {
          vendedorId: 'vendedor-r22c',
          periodo: '2027-09',
          montoMeta: 1_000,
        },
      },
      {
        method: 'PUT',
        url: '/targets/vendedor-r22c/2027/8',
        body: {
          targetByFamily: { REEL: 100, CANAS: null, LINEAS: null },
          targetVisitas: null,
          updatedBy: 'r22c',
          updatedByEmail: null,
        },
      },
      { method: 'DELETE', url: '/targets/vendedor-r22c/2027/8' },
    ];

    for (const ep of endpoints) {
      const res = await app.request(ep.url, {
        method: ep.method,
        headers: {
          'Content-Type': 'application/json',
          ...bearer(TOKENS.viewer),
        },
        ...(ep.body !== undefined
          ? { body: JSON.stringify(ep.body) }
          : {}),
      });
      expect(res.status, `viewer ${ep.method} ${ep.url}=${res.status}`).toBe(403);
      const body = (await res.json()) as { error: string; code?: string };
      expect(body.error).toBe('forbidden');
      expect(body.code).toBe('role_not_allowed');
    }
  });

  // ===================================================================
  // 7) Contrato preservado: 401 sin token (NO 403 para missing token).
  // ===================================================================
  it('POST /targets sin Authorization = 401 missing_token (NO 403)', async () => {
    const res = await app.request('/targets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vendedorId: 'vendedor-r22c',
        periodo: '2027-10',
        montoMeta: 1,
      }),
    });
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: string; code?: string };
    expect(body.error).toBe('unauthorized');
    expect(body.code).toBe('missing_token');
  });

  // ===================================================================
  // 8) PATCH no soportado — contrato: 404 o 405, NO 500.
  //    (Verifica robustez: si alguien agrega PATCH sin RBAC, falla visible.)
  // ===================================================================
  it('PATCH /targets/:v/:y/:m [reader] NO leak 500', async () => {
    const res = await app.request('/targets/vendedor-r22c/2027/3', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...bearer(TOKENS.viewer),
      },
      body: JSON.stringify({ montoMeta: 1 }),
    });
    // PATCH no implementado → 404 (Hono default) o 405. Ambos aceptables.
    expect([403, 404, 405]).toContain(res.status);
    expect(res.status).not.toBe(500);
  });

  // ===================================================================
  // 9) CROSS-CHECK — el 403 del middleware NO revela info del rol
  //    requerido como vendor_scope (secrecy level mantenido).
  // ===================================================================
  it('POST /targets [viewer] 403 incluye role_not_allowed (NO vendor_scope_violation)', async () => {
    const res = await app.request('/targets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...bearer(TOKENS.viewer) },
      body: JSON.stringify({
        vendedorId: 'vendedor-ajeno',
        periodo: '2027-11',
        montoMeta: 1,
      }),
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as {
      error: string;
      code?: string;
      required?: readonly string[];
      got?: string;
    };
    expect(body.code).toBe('role_not_allowed');
    // Hallazgo H1 fix: NO debe ser 'vendor_scope_violation' (eso seria el
    // guard secundario, pero el middleware atrapa primero).
    expect(body.code).not.toBe('vendor_scope_violation');
    expect(Array.isArray(body.required)).toBe(true);
    expect(body.got).toBe('reader');
  });
});
