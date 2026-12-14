import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { esEmpleadoMaster, separarEmpleados } from '../../src/pure/master-empleados.js';

const tienda = { nombre: 'TIENDA', vendor: 'ZONA', sapCardCode: 'C100' };
const porVendedor = { nombre: 'A', vendor: 'EMPLEADO', sapCardCode: 'C200' };
const porCodigo = { nombre: 'B', vendor: '', sapCardCode: 'EMPL300' };

describe('empleados en Master Clientes', () => {
  it('reconoce los cargados como Empleado y los de código EMPL', () => {
    expect(esEmpleadoMaster(porVendedor)).toBe(true);
    expect(esEmpleadoMaster(porCodigo)).toBe(true);
    expect(esEmpleadoMaster({ vendor: ' empleado ' })).toBe(true);
  });

  it('no confunde tiendas', () => {
    expect(esEmpleadoMaster(tienda)).toBe(false);
    expect(esEmpleadoMaster({ nombre: 'EMPLEADO DEL MES', vendor: '' })).toBe(false);
    expect(esEmpleadoMaster(null)).toBe(false);
  });

  it('oculta solo si está tildado y siempre informa cuántos hay', () => {
    const lista = [tienda, porVendedor, porCodigo];
    expect(separarEmpleados(lista, true)).toEqual({ visibles: [tienda], empleados: 2 });
    expect(separarEmpleados(lista, false)).toEqual({ visibles: lista, empleados: 2 });
  });

  it('el check viene tildado por defecto', () => {
    const html = readFileSync('index.html', 'utf8');
    expect(html).toMatch(/<input type="checkbox" id="mc-ocultar-empleados"[^>]* checked/);
    expect(html).toContain('No mostrar empleados');
  });
});

describe('exportación del Master Clientes', () => {
  const SRC = readFileSync('src/domains/exports-core.js', 'utf8');
  const EXPORT = SRC.slice(
    SRC.indexOf('window.exportMasterClientes ='),
    SRC.indexOf('window.exportPreciosStock =')
  );

  it('los empleados no van con las tiendas ni a un export con vendedor', () => {
    expect(EXPORT.match(/\(esEmpleado \? rowsEmpleados : rows\)\.push\(/g)).toHaveLength(2);
    expect(EXPORT.match(/if \(esEmpleado\) \{\s*if \(scopeSet !== null\) return;/g)).toHaveLength(
      2
    );
    expect(EXPORT).toContain('delete fila.VENDEDOR_ASIGNADO;');
  });

  it('usa el vendedor del cliente, no el de la localidad', () => {
    expect(EXPORT).toContain('getEffectiveVendorForClient(p, name)');
    expect(EXPORT).not.toMatch(/const vendor = p\.vendor/);
  });
});
