/**
 * Smoke test manual del flow auth -> catalog.
 * Uso: pnpm --filter @shimano/api exec tsx scripts/smoke-auth.ts
 */
import { buildApp } from '../src/app.js';
import { signTestJwt } from '../src/auth/jwt.js';

const SECRET = 'dev-only-secret-nunca-usar-en-prod-xxxxxxxxxxxx';

async function main() {
  const app = buildApp();

  const results: Array<{ step: string; status: number; body: unknown }> = [];

  // 1. No token -> 401
  let r = await app.request('/catalog');
  results.push({ step: 'no_token', status: r.status, body: await r.json() });

  // 2. Valid vendedor token -> 200
  const vendedorTok = signTestJwt(
    { sub: 'u1', email: null, role: 'vendedor', vendorKey: 'vendedor-1' },
    SECRET,
  );
  r = await app.request('/catalog?marca=SHIMANO', {
    headers: { Authorization: `Bearer ${vendedorTok}` },
  });
  const j = (await r.json()) as { total: number };
  results.push({ step: 'vendedor_catalog', status: r.status, body: { total: j.total } });

  // 3. Cross-vendor -> 403
  r = await app.request('/vendedor/vendedor-2/pedidos', {
    headers: { Authorization: `Bearer ${vendedorTok}` },
  });
  results.push({ step: 'cross_vendor', status: r.status, body: await r.json() });

  // 4. Admin -> 200 any vendor
  const adminTok = signTestJwt(
    { sub: 'admin1', email: 'admin@example.test', role: 'admin', vendorKey: null },
    SECRET,
  );
  r = await app.request('/admin/pedidos', { headers: { Authorization: `Bearer ${adminTok}` } });
  const j2 = (await r.json()) as { total: number };
  results.push({ step: 'admin_all_pedidos', status: r.status, body: { total: j2.total } });

  // 5. Metrics
  r = await app.request('/metrics');
  const m = (await r.json()) as { metrics: unknown[] };
  results.push({ step: 'metrics', status: r.status, body: { routes_seen: m.metrics.length } });

  // eslint-disable-next-line no-console
  console.log(JSON.stringify(results, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
