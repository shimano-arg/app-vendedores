// @ts-check
/**
 * Un vendedor ve las órdenes en espera de los clientes que el Master ACTUAL le
 * asigna, aunque la orden haya quedado grabada con el usuario de otro.
 * Datos ficticios.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { masterRowVendor } from '../../../src/pure/resolve-client-vendor.js';
import {
  filterWaitlistsForVendor,
  isWaitlistVisibleForVendor,
} from '../../../src/pure/waitlist-visibility.js';

const altas = [{ cardCodeSap: 'C100', comercio: 'JUAN PEREZ', assignedVendor: 'PACHI' }];
const master = (/** @type {any} */ w) =>
  masterRowVendor({ cardCode: w.clientCardCode, approvedAltas: altas, points: [] });
const mal = { clientCardCode: 'C100', ownerUid: 'u-pachi', assignedVendorUid: 'u-mauri' };
const ajena = { clientCardCode: 'C200', ownerUid: 'u-pachi', assignedVendorUid: 'u-mauri' };

describe('visibilidad de la espera según el Master', () => {
  it('el vendedor del Master la ve aunque tenga grabado otro usuario', () => {
    expect(isWaitlistVisibleForVendor(mal, 'u-pachi', 'PACHI')).toBe(false);
    expect(isWaitlistVisibleForVendor(mal, 'u-pachi', 'Pachi ', master)).toBe(true);
  });

  it('no abre órdenes de clientes que el Master no le asigna', () => {
    expect(filterWaitlistsForVendor([mal, ajena], 'u-pachi', 'PACHI', master)).toEqual([mal]);
    expect(isWaitlistVisibleForVendor(mal, 'u-otro', 'OTRO', master)).toBe(false);
    expect(isWaitlistVisibleForVendor(ajena, 'u-x', '', master)).toBe(false);
  });

  it('sidebar, Estado y Planner usan el Master', () => {
    const html = readFileSync('index.html', 'utf8');
    expect(html).toContain('_filterFn(arr, _myUid, _myVendor, window._waitlistMasterVendor)');
    expect(html).toContain(
      '_filterFnE(_arrEsperaRaw, _myUid, _myVendor, window._waitlistMasterVendor)'
    );
    expect(html).toContain('window._waitlistMasterVendor(data)');
  });
});
