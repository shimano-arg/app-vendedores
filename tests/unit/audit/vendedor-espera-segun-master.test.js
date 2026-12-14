// @ts-check
/**
 * El vendedor de una orden en espera tiene que ser el que muestra el Master
 * Clientes. Caso: un nombre del padrón viejo (POINTS) mapeado al mismo CardCode
 * que un alta SAP le ganaba al vendedor del alta. Datos ficticios.
 */
import { describe, expect, it } from 'vitest';
import { resolveClientVendorFromMaster as resolveCore } from '../../../functions/core/resolve-client-vendor-core.js';
import {
  masterRowVendor,
  resolveClientVendorFromMaster as resolvePure,
} from '../../../src/pure/resolve-client-vendor.js';
import {
  buildVendorFilterOptions,
  filterWaitlistsByVendor,
  waitlistVendorKey,
} from '../../../src/pure/waitlist-sidebar-summary.js';

const ALTA = {
  cardCodeSap: 'C100',
  comercio: 'JUAN PEREZ',
  fantasia: 'PEREZ',
  provincia: 'ENTRE RIOS',
  localidad: 'PUEBLO UNO',
  assignedVendor: 'PACHI',
};
const POINT_VIEJO = {
  name: 'Pueblo Dos',
  province: 'ENTRE RIOS',
  vendor: 'MAURICIO GIL',
  clients: ['PEREZ'],
};
const USERS = [
  { uid: 'u-pachi', email: 'p@example.com', vendorKey: 'PACHI' },
  { uid: 'u-mauri', email: 'm@example.com', vendorKey: 'MAURICIO GIL' },
];
const deps = {
  points: [POINT_VIEJO],
  approvedAltas: [ALTA],
  users: USERS,
  getEffectiveVendorForClient: (/** @type {any} */ p) => p.vendor,
  sapGetClienteCode: (/** @type {string} */ n) => (n === 'PEREZ' ? 'C100' : ''),
};

describe.each([
  ['pure', resolvePure],
  ['core', resolveCore],
])('resolver (%s): mismo vendedor que el Master', (_n, resolve) => {
  it('el alta SAP con ese CardCode le gana a un homónimo del padrón viejo', () => {
    const r = resolve({ cardCode: 'c100 ', clientName: 'JUAN PEREZ', ...deps });
    expect(r.vendorKey).toBe('PACHI');
    expect(r.vendorUid).toBe('u-pachi');
  });

  it('si el punto es la misma fila que el alta (nombre + provincia), manda el punto', () => {
    const points = [{ ...POINT_VIEJO, clients: ['Juan Perez'] }];
    const r = resolve({ cardCode: 'C100', clientName: 'JUAN PEREZ', ...deps, points });
    expect(r.vendorKey).toBe('MAURICIO GIL');
  });

  it('misma fila pero el Master no muestra el punto (sin confirmar en SAP): manda el alta', () => {
    const points = [{ ...POINT_VIEJO, clients: ['JUAN PEREZ'] }];
    const r = resolve({
      cardCode: 'C100',
      clientName: 'JUAN PEREZ',
      ...deps,
      points,
      isSapConfirmed: () => false,
    });
    expect(r.vendorKey).toBe('PACHI');
  });

  it('alta sin vendedor: sigue cayendo al punto', () => {
    const approvedAltas = [{ ...ALTA, assignedVendor: '' }];
    const r = resolve({ cardCode: 'C100', clientName: 'JUAN PEREZ', ...deps, approvedAltas });
    expect(r.vendorKey).toBe('MAURICIO GIL');
  });

  it('cliente sin alta: sigue usando el punto', () => {
    const r = resolve({ cardCode: 'C100', clientName: 'PEREZ', ...deps, approvedAltas: [] });
    expect(r.vendorKey).toBe('MAURICIO GIL');
  });
});

describe('órdenes en espera ya guardadas', () => {
  const w = { clientCardCode: 'C100', clientName: 'JUAN PEREZ', vendorAssigned: 'MAURICIO GIL' };
  const otra = { clientCardCode: 'C200', clientName: 'OTRO', vendorAssigned: 'MAURICIO GIL' };
  const master = (/** @type {any} */ x) =>
    masterRowVendor({ cardCode: x.clientCardCode, clientName: x.clientName, ...deps });

  it('muestra el vendedor del Master, no la copia guardada', () => {
    expect(waitlistVendorKey(w, master)).toBe('PACHI');
  });

  it('si el Master no tiene el cliente, conserva lo guardado', () => {
    expect(masterRowVendor({ cardCode: 'C200', clientName: 'OTRO', ...deps })).toBe('');
    expect(waitlistVendorKey(otra, master)).toBe('MAURICIO GIL');
    expect(waitlistVendorKey(w)).toBe('MAURICIO GIL');
  });

  it('el filtro por vendedor usa el mismo criterio', () => {
    expect(buildVendorFilterOptions([w, otra], master).map((o) => o.key)).toEqual([
      'MAURICIO GIL',
      'PACHI',
    ]);
    expect(filterWaitlistsByVendor([w, otra], 'PACHI', master)).toEqual([w]);
    expect(filterWaitlistsByVendor([w, otra], 'MAURICIO GIL', master)).toEqual([otra]);
  });
});
