// Alta del vendedor JONATHAN (VDE, zona Z3, pareja de Santiago), 22/12/2026.
// Comprueba que la zona aparece en todas las listas fijas de vendedores.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VDI_PARTNERS_FALLBACK } from '../../functions/core/pedidos-del-mes-core.js';

const leer = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const html = leer('index.html');
const constJson = (nombre) => {
  const linea = html.split('\n').find((l) => l.startsWith(`const ${nombre} = `));
  return JSON.parse(
    linea
      .slice(linea.indexOf('=') + 1)
      .trim()
      .replace(/;$/, '')
  );
};
const PROVS = ['JUJUY', 'SALTA', 'TUCUMAN', 'SANTIAGO DEL ESTERO'];

describe('alta de JONATHAN', () => {
  it('es una zona del mapa (Z3) y aparece en el selector de zonas', () => {
    const v = constJson('VENDORS').find((x) => x.key === 'JONATHAN');
    expect(v).toMatchObject({ zone: 'Z3' });
    expect(html).toContain('<option value="JONATHAN">Z3 - Jonathan');
  });

  it('el mapa pinta sus cuatro provincias con su zona', () => {
    for (const p of PROVS) expect(html).toContain(`'${p}': 'JONATHAN',`);
    const puntos = constJson('POINTS').filter((x) => PROVS.includes(x.province));
    expect(puntos.length).toBeGreaterThan(0);
    expect(puntos.every((x) => x.vendor === 'JONATHAN')).toBe(true);
    const prov = constJson('PROV_AGG').filter((x) => PROVS.includes(x.province));
    expect(prov.map((x) => x.vendor)).toEqual(prov.map(() => 'JONATHAN'));
  });

  it('es VDE y pareja de Santiago en pantalla y en el servidor', () => {
    expect(html).toMatch(/const VDE_VENDOR_KEYS = new Set\(\[[^\]]*'JONATHAN'/);
    expect(html).toContain("'SANTIAGO ESTEBAN': ['MAURICIO GIL', 'PACHI', 'JONATHAN'],");
    expect(VDI_PARTNERS_FALLBACK['SANTIAGO ESTEBAN']).toContain('JONATHAN');
  });

  it('los clientes nuevos de sus provincias se le asignan a él', () => {
    const src = leer('src/domains/master-clientes.js');
    expect(src).toContain(
      "const JONATHAN_PROVS = ['JUJUY', 'SALTA', 'TUCUMAN', 'SANTIAGO DEL ESTERO'];"
    );
    expect(src).toContain("if (JONATHAN_PROVS.includes(p)) return 'JONATHAN';");
    expect(src).toContain("const SANTIAGO_PROVS = ['SAN JUAN', 'CATAMARCA', 'LA RIOJA'];");
  });

  it('cartera, exportaciones, campañas, tableros y reporte lo reconocen', () => {
    expect(leer('src/domains/cartera-vendor.js')).toContain("  'JONATHAN',");
    expect(leer('src/domains/exports-core.js').match(/JONATHAN: 'SANTIAGO ESTEBAN'/g)).toHaveLength(
      2
    );
    expect(leer('src/domains/campanias.js')).toContain("JONATHAN: 'JONATHAN',");
    expect(leer('src/domains/dashboard.js')).toContain("['SANTIAGO ESTEBAN', 'PACHI', 'JONATHAN']");
    expect(leer('functions/core/ventas-report-core.js')).toContain("  'JONATHAN',");
  });
});
