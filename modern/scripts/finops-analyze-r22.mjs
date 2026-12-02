#!/usr/bin/env node
/**
 * finops-analyze-r22.mjs — R22 Frente E — agregacion de mediciones segregadas
 *
 * QUE HACE:
 *   Lee los 3 outputs de la medicion segregada:
 *     - modern/scripts/docker-stats-R22.csv       (sampler cgroup via docker stats)
 *     - modern/scripts/pg-stats-connections-R22.csv (sampler pg_stat_activity)
 *     - modern/scripts/load-test-results.json       (cliente load-test desde otra maquina)
 *
 *   Y emite un JSON consolidado con avg/p50/p95/p99/peak por container + attribution.
 *
 * COMO INTERPRETARLO:
 *   - cpu_pct.api.p95 debe ser < 80 para evitar min_instances>0.
 *   - mem_mb.api.peak * 1.2 (margin) define el Cloud Run memory tier.
 *   - cpu_pct.postgres.peak > 60 sostenido → considerar db-custom-2-7680.
 *   - attribution_pct muestra cuanto del CPU host-wide va a cada container → saneos
 *     la metrica de R21 que mezclaba load-test + server.
 *
 * USO:
 *   node modern/scripts/finops-analyze-r22.mjs \
 *     --docker=modern/scripts/docker-stats-R22.csv \
 *     --pg=modern/scripts/pg-stats-connections-R22.csv \
 *     --client=modern/scripts/load-test-results.json \
 *     --out=modern/scripts/finops-r22-analysis.json
 *
 * PREREQUISITO:
 *   Los 3 archivos de input deben existir. Si alguno falta, el analisis se emite
 *   SOLO para los disponibles y declara el gap en el campo `missing_inputs`.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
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

const dockerCsv = ARG.docker || 'modern/scripts/docker-stats-R22.csv';
const pgCsv = ARG.pg || 'modern/scripts/pg-stats-connections-R22.csv';
const clientJson = ARG.client || 'modern/scripts/load-test-results.json';
const outFile = ARG.out || 'modern/scripts/finops-r22-analysis.json';

// ---------- helpers ----------
function pct(arr, p) {
  if (!arr.length) return null;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(idx, sorted.length - 1))];
}

function mean(arr) {
  if (!arr.length) return null;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function stats(arr) {
  if (!arr.length) return null;
  return {
    n: arr.length,
    avg: round(mean(arr), 4),
    p50: round(pct(arr, 50), 4),
    p95: round(pct(arr, 95), 4),
    p99: round(pct(arr, 99), 4),
    peak: round(Math.max(...arr), 4),
  };
}

function round(n, d = 4) {
  if (n == null || isNaN(n)) return null;
  return Math.round(n * Math.pow(10, d)) / Math.pow(10, d);
}

// ---------- parse docker stats ----------
function parseDockerCsv(path) {
  if (!existsSync(path)) return null;
  const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return null;
  const header = lines[0].split(',');
  const idx = (col) => header.indexOf(col);
  const rows = lines.slice(1).map((l) => {
    const cells = l.split(',');
    return {
      ts: cells[idx('timestamp_utc')],
      container: cells[idx('container')],
      cpuPct: parseFloat(cells[idx('cpu_pct')]),
      memMb: parseFloat(cells[idx('mem_mb')]),
      memPct: parseFloat(cells[idx('mem_pct')]),
    };
  });

  const byContainer = {};
  for (const r of rows) {
    if (!byContainer[r.container]) byContainer[r.container] = { cpuPct: [], memMb: [] };
    if (!isNaN(r.cpuPct)) byContainer[r.container].cpuPct.push(r.cpuPct);
    if (!isNaN(r.memMb)) byContainer[r.container].memMb.push(r.memMb);
  }

  const summary = {};
  for (const [c, data] of Object.entries(byContainer)) {
    summary[c] = {
      cpu_pct: stats(data.cpuPct),
      mem_mb: stats(data.memMb),
    };
  }
  return { rows: rows.length, byContainer: summary };
}

// ---------- parse pg connections ----------
function parsePgCsv(path) {
  if (!existsSync(path)) return null;
  const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return null;
  const rows = lines.slice(1).map((l) => {
    const [ts, state, count] = l.split(',');
    return { ts, state, count: parseInt(count, 10) };
  });

  // reconstruir totales por timestamp
  const perTs = {};
  for (const r of rows) {
    if (!perTs[r.ts]) perTs[r.ts] = { active: 0, idle: 0, total: 0 };
    if (r.state === 'active') perTs[r.ts].active += r.count;
    else if (r.state === 'idle') perTs[r.ts].idle += r.count;
    perTs[r.ts].total += r.count;
  }

  const actives = Object.values(perTs).map((v) => v.active);
  const idles = Object.values(perTs).map((v) => v.idle);
  const totals = Object.values(perTs).map((v) => v.total);

  return {
    samples: Object.keys(perTs).length,
    active_connections: stats(actives),
    idle_connections: stats(idles),
    total_connections: stats(totals),
  };
}

// ---------- parse client load-test ----------
function parseClientJson(path) {
  if (!existsSync(path)) return null;
  try {
    const raw = readFileSync(path, 'utf8');
    const data = JSON.parse(raw);
    // compat con output load-test-finops.mjs R21
    const out = {
      total_requests: data.totals?.requests || data.totalRequests || null,
      error_count: data.totals?.errors || data.totalErrors || null,
      duration_s: data.durationSeconds || data.duration_s || null,
      throughput_rps: data.throughputRps || data.throughput_rps || null,
      latency_ms: {
        p50: data.latency?.p50 ?? data.latencyP50Ms ?? null,
        p95: data.latency?.p95 ?? data.latencyP95Ms ?? null,
        p99: data.latency?.p99 ?? data.latencyP99Ms ?? null,
      },
      per_endpoint: data.perEndpoint || null,
    };
    return out;
  } catch (e) {
    return { error: e.message };
  }
}

// ---------- main ----------
const docker = parseDockerCsv(dockerCsv);
const pg = parsePgCsv(pgCsv);
const client = parseClientJson(clientJson);

// attribution: % de CPU host-wide por container (si host CPU peak = 400% con 4 cores)
let attribution = null;
if (docker && docker.byContainer) {
  const totals = {};
  for (const [c, s] of Object.entries(docker.byContainer)) {
    if (s.cpu_pct?.avg != null) totals[c] = s.cpu_pct.avg;
  }
  const sum = Object.values(totals).reduce((a, b) => a + b, 0);
  attribution = {};
  for (const [c, avg] of Object.entries(totals)) {
    attribution[c] = round((avg / sum) * 100, 2);
  }
}

const missing = [];
if (!docker) missing.push(dockerCsv);
if (!pg) missing.push(pgCsv);
if (!client) missing.push(clientJson);

const out = {
  generated_at: new Date().toISOString(),
  report_version: 'R22 Frente E v1.0',
  methodology: 'R22 segregated: docker stats (cgroup) + pg_stat_activity + client (separate host).',
  inputs: { docker: dockerCsv, pg: pgCsv, client: clientJson },
  missing_inputs: missing,
  server_side: {
    docker_stats: docker,
    postgres: pg,
    cpu_attribution_pct: attribution,
  },
  client_side: {
    load_test: client,
  },
  interpretation_hints: {
    cloud_run_api_vcpu: 'if cpu_pct.api.p95 < 80 → 1 vCPU; else consider 2 vCPU',
    cloud_run_api_mem: 'cloud_run_mem_tier_bytes = ceil(mem_mb.api.peak * 1.2 MB)',
    cloud_sql_tier: 'if postgres.active_connections.peak < 50 and cpu_pct.postgres.p95 < 40 → db-g1-small viable; else db-custom-1-3840',
    budget_target: 'USD 100/mes (R21 §11)',
    baseline_anchor: 'USD 73.12/mes (R19 §11 + R21 §11)',
  },
};

writeFileSync(outFile, JSON.stringify(out, null, 2), 'utf8');

console.log(`Analysis emitted to ${outFile}`);
console.log(`Missing inputs: ${missing.length ? missing.join(', ') : 'none'}`);
if (docker) {
  console.log('\nContainer CPU avg / peak:');
  for (const [c, s] of Object.entries(docker.byContainer)) {
    console.log(`  ${c}: cpu avg=${s.cpu_pct?.avg}% peak=${s.cpu_pct?.peak}% | mem avg=${s.mem_mb?.avg} MB peak=${s.mem_mb?.peak} MB`);
  }
}
if (attribution) {
  console.log('\nCPU attribution (% of combined container CPU):');
  for (const [c, p] of Object.entries(attribution)) console.log(`  ${c}: ${p}%`);
}
if (pg) {
  console.log(`\nPG active_connections: avg=${pg.active_connections?.avg} peak=${pg.active_connections?.peak}`);
}
