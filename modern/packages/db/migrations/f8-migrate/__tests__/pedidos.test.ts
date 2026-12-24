import { describe, expect, it } from 'vitest';
import { transformPedidos, type Lookups } from '../src/collections/pedidos.js';

const lookups: Lookups = {
  vendedoresById: new Set(['VEND-SIM-01']),
  clientesByCardCode: new Map([['CARD-0001', 'CLI-SIM-0001']]),
};

let counter = 0;
const genUuid = () => `uuid-${++counter}`;

describe('pedidos.ts', () => {
  it('migra header + lineas con FKs validas', () => {
    counter = 0;
    const { headers, lineas, skipped } = transformPedidos(
      [
        {
          id: 'PED-01',
          vendorKey: 'VEND-SIM-01',
          cardCode: 'CARD-0001',
          state: 'confirmed',
          docNum: 100,
          lines: [
            { sku: 'SIM-PRD-001', qty: 2, precioUnit: 100, origen: 'app' },
            { sku: 'SIM-PRD-002', qty: 1, precioUnit: 200, origen: 'sap' },
          ],
        },
      ],
      lookups,
      genUuid,
    );
    expect(headers).toHaveLength(1);
    expect(headers[0]).toMatchObject({
      legacy_firestore_id: 'PED-01',
      vendedor_id: 'VEND-SIM-01',
      cliente_id: 'CLI-SIM-0001',
      state: 'confirmed',
      doc_num: 100,
    });
    expect(lineas).toHaveLength(2);
    expect(lineas[0].pedido_id).toBe(headers[0].id);
    expect(skipped).toHaveLength(0);
  });

  it('skipea pedidos con vendorKey no mapeado', () => {
    counter = 0;
    const { headers, skipped } = transformPedidos(
      [
        {
          id: 'PED-OR',
          vendorKey: 'VEND-ORPH',
          cardCode: 'CARD-0001',
          state: 'pending',
          lines: [],
        },
      ],
      lookups,
      genUuid,
    );
    expect(headers).toHaveLength(0);
    expect(skipped).toHaveLength(1);
    expect(skipped[0].reason).toContain('vendorKey');
  });

  it('skipea pedidos con cardCode no mapeado', () => {
    counter = 0;
    const { headers, skipped } = transformPedidos(
      [
        {
          id: 'PED-CL',
          vendorKey: 'VEND-SIM-01',
          cardCode: 'CARD-9999',
          state: 'pending',
          lines: [],
        },
      ],
      lookups,
      genUuid,
    );
    expect(headers).toHaveLength(0);
    expect(skipped).toHaveLength(1);
    expect(skipped[0].reason).toContain('cardCode');
  });
});
