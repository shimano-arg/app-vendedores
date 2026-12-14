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
