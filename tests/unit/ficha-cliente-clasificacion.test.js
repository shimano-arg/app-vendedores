import { describe, expect, it } from 'vitest';
import { calcClientDiscount } from '../../src/pure/discount.js';
import { labelForFichaField } from '../../src/pure/ficha-cliente-labels.js';
import { buildFichaClienteMaster } from '../../src/pure/ficha-cliente-master.js';

/** @param {any} cm */
const comercial = (cm) => {
  const secs = buildFichaClienteMaster({ entry: { nombre: 'TIENDA PRUEBA' }, cm });
  const rows = (secs.find((s) => s.key === 'comercial') || { rows: [] }).rows;
  return Object.fromEntries(rows.map((r) => [r.label, r.value]));
};

describe('Ficha del Master: clasificación comercial', () => {
  it('muestra la segmentación cargada con textos legibles', () => {
    const r = comercial({
      segmentacionComercial: {
        categoriaCliente: 'B',
        tipoCliente: 'MEDIANO',
        cicloVida: 'CON_POTENCIAL',
        frecuenciaCompra: 'BAJA',
      },
    });
    expect(r['Categoría de cliente']).toBe('B — Cliente consolidado');
    expect(r['Tamaño del cliente']).toBe('Mediano');
    expect(r['Ciclo de vida']).toBe('Con potencial');
    expect(r['Frecuencia de compra']).toBe('Baja');
  });

  it('no agrega filas si no hay segmentación', () => {
    const r = comercial({ fidelidad: 'ALTA' });
    expect(r.Fidelidad).toBe('Alta');
    expect(r['Categoría de cliente']).toBeUndefined();
    expect(r['Ciclo de vida']).toBeUndefined();
  });
});

describe('Categoría D', () => {
  it('tiene texto propio y no da descuento', () => {
    expect(labelForFichaField('cliTipo', 'D')).toBe('D - sin descuento');
    expect(calcClientDiscount({ cliTipo: 'D' }, 1000000, 'CONTADO').pctTotal).toBe(0);
  });
});

describe('Estado en SAP', () => {
  /** @param {any} alta */
  const estado = (alta) => {
    const secs = buildFichaClienteMaster({ entry: { nombre: 'X', tipo: 'sap_alta' }, alta });
    const rows = (secs.find((s) => s.key === 'identificacion') || { rows: [] }).rows;
    return (rows.find((r) => r.label === 'Estado en SAP') || {}).value;
  };
  it('tNO no cuenta como bloqueado ni como activo', () => {
    expect(estado({ sapValid: 'tYES', sapFrozen: 'tNO' })).toBe('Activo');
    expect(estado({ sapValid: 'tNO', sapFrozen: 'tYES' })).toBe('Inactivo · Bloqueado');
  });
  it('sigue aceptando valores sí/no y no inventa si falta el dato', () => {
    expect(estado({ sapValid: true, sapFrozen: false })).toBe('Activo');
    expect(estado({ sapValid: '', sapFrozen: '' })).toBeUndefined();
  });
});
