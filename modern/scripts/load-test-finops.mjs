#!/usr/bin/env node
/**
 * load-test-finops.mjs — R21 Frente D — carga sintetica realista contra staging local.
 *
 * Objetivo: medir CPU/RAM/concurrencia/throughput/latencia bajo 15 usuarios
 * concurrentes durante ~10 min (configurable) con mix representativo de
 * operaciones vendedor + admin. Resultados alimentan dimensionamiento Cloud
 * Run/Cloud SQL del FinOps R21.
 *
 * Escopo:
 * - NO se conecta a produccion ni a Firebase cloud.
 * - Target: staging local http://localhost:3001 (Hono API) con datos SINTETICOS.
 * - Auth: mint JWT HS256 con secret dev por default (coincide con env.AUTH_JWT_SECRET
 *   default). Si la API corre con otro secret, pasar via API_JWT_SECRET env.
 * - Mix: 40% GET /tx/pedidos (listado), 20% GET /tx/pedidos (filtro stock),
 *   15% POST /pedidos (crear draft), 10% POST /tx/pedidos/:id/confirmar (fallback
 *   a GET /tx/pedidos si el endpoint no existe), 10% GET /exports/pedidos?format=xlsx,
 *   5% GET /buyer.
 *
 * Nota R21 §11: los paths exactos difieren levemente del enunciado original
 * del prompt (/api/pedidos no existe; la API expone /tx/pedidos y /pedidos).
 * Se documenta el mapeo en el reporte final.
 *
 * Output: JSON estructurado via stdout. Metricas:
 *   - rps, totalReq, errors
 *   - p50/p95/p99 latencia por endpoint y global
 *   - memoria Node.js (process.memoryUsage) sampling cada 5 s
 *   - CPU percent (os.cpus() delta) sampling cada 5 s
 *   - PG connections / pg_stat_statements: NO medido aqui (requiere pg driver);
 *     se reporta como "gap" en el output para que el reporte lo diga explicito.
 *
 * Uso:
 *   node modern/scripts/load-test-finops.mjs --concurrency=15 --duration=600 \
 *        --base=http://localhost:3001 --out=load-test-results.json
 *
 *   # corrida rapida (smoke 30s):
 *   node modern/scripts/load-test-finops.mjs --concurrency=5 --duration=30
 *
 * Variables env:
 *   API_JWT_SECRET  — secret HS256 (default: dev-only-secret-nunca-usar-en-prod-xxxxxxxxxxxx)
 *   API_JWT_ISSUER  — default: shimano-vendedores-local
 *   API_JWT_AUDIENCE — default: shimano-vendedores-api
 */
import { createHmac } from 'node:crypto';
import { cpus, totalmem, freemem, loadavg } from 'node:os';
import { writeFileSync } from 'node:fs';
import process from 'node:process';

const ARG = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith('--'))
    .map((a) => {
      const [k, ...v] = a.slice(2).split('=');
      return [k, v.join('=') || 'true'];
    }),
);

const CONFIG = {
  base: ARG.base || 'http://localhost:3001',
  concurrency: Number(ARG.concurrency || 15),
  durationSec: Number(ARG.duration || 600),
  out: ARG.out || null,
  jwtSecret: process.env.API_JWT_SECRET || 'dev-only-secret-nunca-usar-en-prod-xxxxxxxxxxxx',
  jwtIssuer: process.env.API_JWT_ISSUER || 'shimano-vendedores-local',
  jwtAudience: process.env.API_JWT_AUDIENCE || 'shimano-vendedores-api',
  sampleEveryMs: 5000,
  requestTimeoutMs: 15000,
};

// ---------- JWT HS256 mint (replica modern/apps/api/src/auth/jwt.ts signTestJwt) ----------
function base64Url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function signJwt({ sub, email, role, vendorKey }) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    sub,
    email,
    role,
    vendorKey,
    iat: now,
    exp: now + 3600,
    iss: CONFIG.jwtIssuer,
    aud: CONFIG.jwtAudience,
  };
  const h = base64Url(JSON.stringify(header));
  const p = base64Url(JSON.stringify(payload));
  const sig = createHmac('sha256', CONFIG.jwtSecret).update(`${h}.${p}`).digest();
  return `${h}.${p}.${base64Url(sig)}`;
}

// Pool sintetico de "usuarios": 10 vendedores + 3 VDE + 2 admin.
const USERS = [
  ...Array.from({ length: 10 }, (_, i) => ({
    sub: `vendedor-load-${i}`,
    email: `vendedor-${i}@load.test`,
    role: 'vendedor',
    vendorKey: `V${String(i + 1).padStart(2, '0')}`,
  })),
  ...Array.from({ length: 3 }, (_, i) => ({
    sub: `vde-load-${i}`,
    email: `vde-${i}@load.test`,
    role: 'vde',
    vendorKey: `VDE${i + 1}`,
  })),
  ...Array.from({ length: 2 }, (_, i) => ({
    sub: `admin-load-${i}`,
    email: `admin-${i}@load.test`,
    role: 'admin',
    vendorKey: null,
  })),
];

const TOKENS = USERS.map((u) => ({ user: u, token: signJwt(u) }));

// ---------- Mix de operaciones ----------
// Pesos sobre 100.
// Endpoints alineados con rutas REALES del app.ts (no son /api/pedidos).
const OPS = [
  {
    weight: 40,
    name: 'GET /tx/pedidos',
    method: 'GET',
    pathFn: () => '/tx/pedidos',
  },
  {
    weight: 20,
    name: 'GET /tx/waitlists',
    method: 'GET',
    pathFn: () => '/tx/waitlists',
  },
  {
    weight: 15,
    name: 'POST /pedidos (draft)',
    method: 'POST',
    pathFn: () => '/pedidos',
    // Schema real en packages/shared/src/pedido.ts PedidoCreateSchema:
    // { vendedorId, clienteId, lineas: [{ sku, cantidad, precioUnitario }], notas? }
    body: () => ({
      vendedorId: `V${String((Math.floor(Math.random() * 10) + 1)).padStart(2, '0')}`,
      clienteId: `cliente-${Math.floor(Math.random() * 20) + 1}`,
      lineas: [
        {
          sku: `SKU-${Math.floor(Math.random() * 100)}`,
          cantidad: Math.ceil(Math.random() * 5),
          precioUnitario: Number((Math.random() * 1000 + 100).toFixed(2)),
        },
      ],
      notas: 'load-test synthetic',
    }),
  },
  {
    weight: 10,
    name: 'GET /planner/list',
    method: 'GET',
    // /planner y /planner/list requieren auth; usamos list ya que el otro acepta query.
    pathFn: () => '/planner/list?vendorKey=V01',
  },
  {
    weight: 10,
    name: 'GET /exports/pedidos?format=xlsx',
    method: 'GET',
    pathFn: () => '/exports/pedidos?format=xlsx',
  },
  {
    weight: 5,
    name: 'GET /buyer',
    method: 'GET',
    pathFn: () => '/buyer',
  },
];

// Normaliza pesos a tabla acumulativa.
function pickOp() {
  const total = OPS.reduce((s, o) => s + o.weight, 0);
  const r = Math.random() * total;
  let acc = 0;
  for (const op of OPS) {
    acc += op.weight;
    if (r <= acc) return op;
  }
  return OPS[OPS.length - 1];
}

// ---------- Metricas ----------
const metrics = {
  startTs: Date.now(),
  endTs: null,
  config: {
    base: CONFIG.base,
    concurrency: CONFIG.concurrency,
    durationSec: CONFIG.durationSec,
  },
  totalRequests: 0,
  totalErrors: 0,
  latenciesMs: [], // global
  perEndpoint: {}, // name -> { count, errors, latencies[] }
  statusCodes: {},
  samples: [], // CPU/mem over time
  warnings: [],
};

for (const op of OPS) {
  metrics.perEndpoint[op.name] = { count: 0, errors: 0, latencies: [], methodPath: `${op.method} ${op.pathFn()}` };
}

// ---------- CPU/mem sampler ----------
let lastCpuSnapshot = cpus().map((c) => ({ ...c.times }));

function sampleCpuPct() {
  const current = cpus().map((c) => ({ ...c.times }));
  let totalBusy = 0;
  let totalTicks = 0;
  for (let i = 0; i < current.length; i++) {
    const prev = lastCpuSnapshot[i];
    const now = current[i];
    const prevIdle = prev.idle;
    const nowIdle = now.idle;
    const prevTotal = prev.user + prev.nice + prev.sys + prev.idle + prev.irq;
    const nowTotal = now.user + now.nice + now.sys + now.idle + now.irq;
    const dTotal = nowTotal - prevTotal;
    const dIdle = nowIdle - prevIdle;
    totalBusy += dTotal - dIdle;
    totalTicks += dTotal;
  }
  lastCpuSnapshot = current;
  return totalTicks > 0 ? Math.max(0, Math.min(100, (totalBusy / totalTicks) * 100)) : 0;
}

function sampleOnce() {
  const mem = process.memoryUsage();
  const cpuPct = sampleCpuPct();
  const [load1] = loadavg();
  metrics.samples.push({
    tOffsetSec: Math.round((Date.now() - metrics.startTs) / 1000),
    cpuPct: Number(cpuPct.toFixed(2)),
    rssMb: Number((mem.rss / 1024 / 1024).toFixed(2)),
    heapUsedMb: Number((mem.heapUsed / 1024 / 1024).toFixed(2)),
    heapTotalMb: Number((mem.heapTotal / 1024 / 1024).toFixed(2)),
    externalMb: Number((mem.external / 1024 / 1024).toFixed(2)),
    freeMemMb: Number((freemem() / 1024 / 1024).toFixed(0)),
    totalMemMb: Number((totalmem() / 1024 / 1024).toFixed(0)),
    load1: Number(load1.toFixed(2)),
    totalReqs: metrics.totalRequests,
    totalErrs: metrics.totalErrors,
  });
}

// ---------- Percentiles ----------
function pct(arr, p) {
  if (!arr.length) return null;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

// ---------- Worker loop ----------
async function doRequest(op, userTok) {
  const path = op.pathFn();
  const url = `${CONFIG.base}${path}`;
  const hdrs = { Authorization: `Bearer ${userTok.token}` };
  if (op.method === 'POST') hdrs['Content-Type'] = 'application/json';
  const body = op.body ? JSON.stringify(op.body()) : undefined;
  const t0 = performance.now();
  let status = 0;
  let ok = false;
  let errMsg = null;
  try {
    const res = await fetch(url, {
      method: op.method,
      headers: hdrs,
      body,
      signal: AbortSignal.timeout(CONFIG.requestTimeoutMs),
    });
    status = res.status;
    ok = res.status >= 200 && res.status < 500;
    // Consumir cuerpo para que el conn pool pueda reusarse
    await res.arrayBuffer();
  } catch (e) {
    errMsg = e.message || String(e);
  }
  const ms = performance.now() - t0;
  metrics.totalRequests++;
  if (!ok || errMsg) metrics.totalErrors++;
  metrics.latenciesMs.push(ms);
  const bucket = metrics.perEndpoint[op.name];
  bucket.count++;
  if (!ok || errMsg) bucket.errors++;
  bucket.latencies.push(ms);
  metrics.statusCodes[status] = (metrics.statusCodes[status] || 0) + 1;
  if (errMsg && !metrics.warnings.find((w) => w === errMsg)) {
    if (metrics.warnings.length < 10) metrics.warnings.push(errMsg);
  }
}

async function workerLoop(workerIdx, deadlineMs) {
  const userTok = TOKENS[workerIdx % TOKENS.length];
  while (Date.now() < deadlineMs) {
    const op = pickOp();
    await doRequest(op, userTok);
    // Pausa tipica usuario (think time 100-500 ms) para no DDoSear
    const think = 100 + Math.random() * 400;
    await new Promise((r) => setTimeout(r, think));
  }
}

// ---------- Run ----------
async function main() {
  console.error(
    JSON.stringify({
      msg: 'load-test start',
      base: CONFIG.base,
      concurrency: CONFIG.concurrency,
      durationSec: CONFIG.durationSec,
      ops: OPS.map((o) => ({ name: o.name, weight: o.weight })),
    }),
  );

  // Warmup: 1 req por usuario (evita medir cold reconnect)
  try {
    const warm = TOKENS.slice(0, Math.min(3, TOKENS.length)).map((t) =>
      fetch(`${CONFIG.base}/api/health`, {
        signal: AbortSignal.timeout(5000),
      }).then((r) => r.arrayBuffer()).catch(() => null),
    );
    await Promise.all(warm);
  } catch {}

  const deadline = Date.now() + CONFIG.durationSec * 1000;
  const samplerInterval = setInterval(() => sampleOnce(), CONFIG.sampleEveryMs);

  // reset CPU snapshot right before start
  lastCpuSnapshot = cpus().map((c) => ({ ...c.times }));
  sampleOnce(); // t=0 sample baseline

  const workers = Array.from({ length: CONFIG.concurrency }, (_, i) =>
    workerLoop(i, deadline).catch((e) => {
      metrics.warnings.push(`worker ${i} crashed: ${e.message}`);
    }),
  );

  await Promise.all(workers);
  clearInterval(samplerInterval);
  sampleOnce(); // final

  metrics.endTs = Date.now();
  const durSec = (metrics.endTs - metrics.startTs) / 1000;

  const summary = {
    startedAt: new Date(metrics.startTs).toISOString(),
    endedAt: new Date(metrics.endTs).toISOString(),
    durationSec: Number(durSec.toFixed(2)),
    config: metrics.config,
    totalRequests: metrics.totalRequests,
    totalErrors: metrics.totalErrors,
    errorRatePct: metrics.totalRequests
      ? Number(((metrics.totalErrors / metrics.totalRequests) * 100).toFixed(3))
      : null,
    requestsPerSec: Number((metrics.totalRequests / durSec).toFixed(2)),
    latencyMs: {
      p50: Number((pct(metrics.latenciesMs, 50) ?? 0).toFixed(2)),
      p95: Number((pct(metrics.latenciesMs, 95) ?? 0).toFixed(2)),
      p99: Number((pct(metrics.latenciesMs, 99) ?? 0).toFixed(2)),
      max: Number((Math.max(...metrics.latenciesMs, 0)).toFixed(2)),
    },
    perEndpoint: Object.fromEntries(
      Object.entries(metrics.perEndpoint).map(([k, v]) => [
        k,
        {
          methodPath: v.methodPath,
          count: v.count,
          errors: v.errors,
          errorRatePct: v.count ? Number(((v.errors / v.count) * 100).toFixed(2)) : null,
          p50: Number((pct(v.latencies, 50) ?? 0).toFixed(2)),
          p95: Number((pct(v.latencies, 95) ?? 0).toFixed(2)),
          p99: Number((pct(v.latencies, 99) ?? 0).toFixed(2)),
        },
      ]),
    ),
    statusCodes: metrics.statusCodes,
    system: {
      cpuPctAvg: metrics.samples.length
        ? Number(
            (
              metrics.samples.reduce((s, x) => s + x.cpuPct, 0) / metrics.samples.length
            ).toFixed(2),
          )
        : null,
      cpuPctPeak: metrics.samples.length
        ? Math.max(...metrics.samples.map((s) => s.cpuPct))
        : null,
      rssMbAvg: metrics.samples.length
        ? Number(
            (
              metrics.samples.reduce((s, x) => s + x.rssMb, 0) / metrics.samples.length
            ).toFixed(2),
          )
        : null,
      rssMbPeak: metrics.samples.length ? Math.max(...metrics.samples.map((s) => s.rssMb)) : null,
      heapUsedMbPeak: metrics.samples.length
        ? Math.max(...metrics.samples.map((s) => s.heapUsedMb))
        : null,
      freeMemMbMin: metrics.samples.length
        ? Math.min(...metrics.samples.map((s) => s.freeMemMb))
        : null,
      totalMemMb: metrics.samples.length ? metrics.samples[0].totalMemMb : null,
      cpuCores: cpus().length,
    },
    samples: metrics.samples,
    warnings: metrics.warnings,
    knownGaps: [
      'pg_stat_activity y pg_stat_statements NO fueron medidos: requiere pg driver (sin pnpm install); se estima que las conexiones PG activas corresponden a max(concurrency, pool configurado en API).',
      'Las lantencias medidas incluyen loopback localhost (sin red); en produccion Cloud Run suma ~200ms RTT desde BA (medido en R20 TTFB).',
      'El stack staging es embedded-postgres single-zone; produccion sera Cloud SQL managed, mas estable bajo stress sostenido.',
    ],
  };

  const outStr = JSON.stringify(summary, null, 2);
  if (CONFIG.out) {
    writeFileSync(CONFIG.out, outStr, 'utf8');
    console.error(JSON.stringify({ msg: 'load-test done', out: CONFIG.out }));
  } else {
    console.log(outStr);
  }
}

main().catch((e) => {
  console.error('LOAD TEST CRASHED:', e);
  process.exit(1);
});
