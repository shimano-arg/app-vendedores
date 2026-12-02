#!/usr/bin/env node
/**
 * finops-run-r23.mjs — Orquestador R23 Frente E
 *
 * Lanza el sampler PowerShell y el load-test node en paralelo,
 * sincroniza duración, y fusiona resultados.
 *
 * Uso:
 *   node scripts/finops-run-r23.mjs --phase=sustained --concurrency=15 --duration=180
 *   node scripts/finops-run-r23.mjs --phase=burst --concurrency=50 --duration=60
 *   node scripts/finops-run-r23.mjs --phase=short --concurrency=5 --duration=45
 */
import { spawn } from 'node:child_process';
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const __filename = fileURLToPath(import.meta.url);
const ROOT = resolve(__dirname, '..');

// Guard: only auto-run when invoked as CLI, not on import.
const isCli = process.argv[1] && resolve(process.argv[1]) === resolve(__filename);
if (!isCli) {
  // Imported as module — do nothing.
  // eslint-disable-next-line no-undef
} else {
  await runMain();
}

async function runMain() {
const ARG = Object.fromEntries(
  process.argv.slice(2).filter(a => a.startsWith('--')).map(a => {
    const [k, ...v] = a.slice(2).split('=');
    return [k, v.join('=') || 'true'];
  })
);

const phase = ARG.phase || 'sustained';
const concurrency = Number(ARG.concurrency || 15);
const duration = Number(ARG.duration || 180);
const interval = Number(ARG.interval || 5);
const base = ARG.base || 'http://localhost:3001';

const samplerCsv = resolve(ROOT, `scripts/logs/finops-r23-${phase}.csv`);
const loadJson = resolve(ROOT, `scripts/logs/load-r23-${phase}.json`);
const samplerScript = resolve(ROOT, 'scripts/finops-measure-windows.ps1');
const loadScript = resolve(ROOT, 'scripts/load-test-finops.mjs');

console.log(`[R23 FinOps] phase=${phase} concurrency=${concurrency} duration=${duration}s`);
console.log(`[R23 FinOps] sampler CSV: ${samplerCsv}`);
console.log(`[R23 FinOps] load JSON:   ${loadJson}`);

// PowerShell sampler — cross to shell:true so the parent cmd handles quoting.
const psCmd = `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& '${samplerScript.replace(/'/g, "''")}' -DurationSec ${duration} -IntervalSec ${interval} -OutCsv '${samplerCsv.replace(/'/g, "''")}'"`;

const samplerProc = spawn(psCmd, [], {
  stdio: ['ignore', 'pipe', 'pipe'],
  shell: true,
});
samplerProc.stdout.on('data', d => process.stdout.write(`[sampler] ${d}`));
samplerProc.stderr.on('data', d => process.stderr.write(`[sampler ERR] ${d}`));

const samplerDone = new Promise((res, rej) => {
  samplerProc.on('exit', code => code === 0 ? res() : rej(new Error(`sampler exit ${code}`)));
  samplerProc.on('error', rej);
});

// Wait 2 seconds for sampler to initialize
await new Promise(r => setTimeout(r, 2000));

// Launch load-test — same duration minus 5s to ensure it ends before sampler
const loadDuration = Math.max(10, duration - 5);
const loadProc = spawn('node', [
  loadScript,
  `--concurrency=${concurrency}`,
  `--duration=${loadDuration}`,
  `--base=${base}`,
  `--out=${loadJson}`,
], { stdio: ['ignore', 'pipe', 'pipe'] });

loadProc.stdout.on('data', d => process.stdout.write(`[load] ${d}`));
loadProc.stderr.on('data', d => process.stderr.write(`[load ERR] ${d}`));

const loadDone = new Promise((res, rej) => {
  loadProc.on('exit', code => code === 0 ? res() : rej(new Error(`load exit ${code}`)));
  loadProc.on('error', rej);
});

await Promise.all([samplerDone, loadDone]);

console.log('\n[R23 FinOps] Phase done, merging results');

if (!existsSync(samplerCsv) || !existsSync(loadJson)) {
  console.error('Missing outputs. Aborting merge.');
  process.exit(1);
}

// Parse sampler CSV
const csvLines = readFileSync(samplerCsv, 'utf8').trim().split('\n');
const header = csvLines[0].split(',');
const rows = csvLines.slice(1).map(l => {
  const vals = l.split(',');
  return Object.fromEntries(header.map((h, i) => [h, vals[i]]));
});

// Aggregate per component
const perComp = {};
for (const r of rows) {
  const c = r.component;
  if (!perComp[c]) perComp[c] = { cpu: [], rss: [], threads: [], handles: [] };
  perComp[c].cpu.push(Number(r.cpu_pct));
  perComp[c].rss.push(Number(r.rss_mb));
  perComp[c].threads.push(Number(r.threads));
  perComp[c].handles.push(Number(r.handles));
}

function stats(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a,b) => a - b);
  const avg = s.reduce((a,b) => a + b, 0) / s.length;
  return {
    avg: Number(avg.toFixed(2)),
    min: s[0],
    max: s[s.length - 1],
    p50: s[Math.floor(s.length * 0.5)],
    p95: s[Math.floor(s.length * 0.95)],
    p99: s[Math.floor(s.length * 0.99)],
  };
}

const merged = {
  phase,
  concurrency,
  duration,
  interval,
  base,
  sampledAt: new Date().toISOString(),
  perComponent: Object.fromEntries(Object.entries(perComp).map(([k, v]) => [k, {
    samples: v.cpu.length,
    cpuPct: stats(v.cpu),
    rssMb: stats(v.rss),
    threadsAvg: Math.round(v.threads.reduce((a,b) => a + b, 0) / v.threads.length),
    handlesAvg: Math.round(v.handles.reduce((a,b) => a + b, 0) / v.handles.length),
  }])),
  loadTest: JSON.parse(readFileSync(loadJson, 'utf8')),
};

const outPath = resolve(ROOT, `scripts/logs/merged-r23-${phase}.json`);
writeFileSync(outPath, JSON.stringify(merged, null, 2));
console.log(`[R23 FinOps] merged: ${outPath}`);

console.log('\nSummary:');
for (const [c, s] of Object.entries(merged.perComponent)) {
  console.log(`  ${c.padEnd(5)}  cpu avg=${s.cpuPct.avg.toFixed(2)}%  p95=${s.cpuPct.p95}%  max=${s.cpuPct.max}%  rss avg=${s.rssMb.avg.toFixed(0)}MB  max=${s.rssMb.max}MB`);
}
console.log(`  load  rps=${merged.loadTest.requestsPerSec}  p50=${merged.loadTest.latencyMs.p50}ms  p95=${merged.loadTest.latencyMs.p95}ms  p99=${merged.loadTest.latencyMs.p99}ms  err=${merged.loadTest.errorRatePct}%`);
}
