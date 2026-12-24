import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * R24 P11.A (D1) - valida horarios cron ART para workers TTL alineados
 * con legacy (expireAsigLinesTTLCF @ 03:00 ART, expireStockAsignadoWaitlistsCF
 * @ 04:00 ART, ambos timeZone America/Argentina/Buenos_Aires).
 *
 * Parsea el YAML documental como texto plano para no agregar dependencia
 * `yaml` al paquete.
 */

interface CronEntry {
  schedule?: string;
  timeZone?: string;
}

function parseScheduler(yaml: string, name: string): CronEntry {
  const lines = yaml.split(/\r?\n/);
  let startIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (new RegExp(`^\\s*-\\s*name:\\s*${name}\\s*$`).test(lines[i]!)) {
      startIdx = i;
      break;
    }
  }
  if (startIdx === -1) {
    throw new Error(`scheduler ${name} no encontrado`);
  }
  const entry: CronEntry = {};
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*-\s*name:/.test(line)) break;
    const scheduleMatch = line.match(/^\s*schedule:\s*"([^"]+)"/);
    if (scheduleMatch) entry.schedule = scheduleMatch[1];
    const tzMatch = line.match(/^\s*timeZone:\s*"([^"]+)"/);
    if (tzMatch) entry.timeZone = tzMatch[1];
  }
  return entry;
}

describe('cron-config.yaml — horarios ART alineados con legacy (R24 P11.A D1)', () => {
  let yaml: string;

  beforeAll(() => {
    const path = resolve(__dirname, '..', 'cron-config.yaml');
    yaml = readFileSync(path, 'utf8');
  });

  it('asig-ttl-sweep corre a las 03:00 ART (paridad legacy expireAsigLinesTTLCF)', () => {
    const entry = parseScheduler(yaml, 'asig-ttl-sweep');
    expect(entry.schedule).toBe('0 3 * * *');
    expect(entry.timeZone).toBe('America/Argentina/Buenos_Aires');
  });

  it('waitlist-ttl-sweep corre a las 04:00 ART (paridad legacy expireStockAsignadoWaitlistsCF)', () => {
    const entry = parseScheduler(yaml, 'waitlist-ttl-sweep');
    expect(entry.schedule).toBe('0 4 * * *');
    expect(entry.timeZone).toBe('America/Argentina/Buenos_Aires');
  });

  it('los dos cron ART no se superponen y respetan secuencia 03→04', () => {
    const asig = parseScheduler(yaml, 'asig-ttl-sweep');
    const wl = parseScheduler(yaml, 'waitlist-ttl-sweep');
    const asigHour = Number.parseInt(asig.schedule!.split(' ')[1]!, 10);
    const wlHour = Number.parseInt(wl.schedule!.split(' ')[1]!, 10);
    expect(asigHour).toBe(3);
    expect(wlHour).toBe(4);
    expect(wlHour).toBeGreaterThan(asigHour);
  });

  it('declara un solo sweep ASIG con el payload del worker moderno', () => {
    expect((yaml.match(/^\s*-\s*name:\s*asig-ttl-sweep\s*$/gm) ?? [])).toHaveLength(1);
    expect(yaml).toContain('ttlDays: 60');
    expect(yaml).toContain('endpoint: POST /internal/asig-ttl/run');
  });
});
