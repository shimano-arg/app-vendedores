// Pedidos en el celular: texto de stock y lista de espera por vendedor.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { etiquetaStock } from '../../src/pure/stock-label.js';
import { filterWaitlistsForVendor } from '../../src/pure/waitlist-visibility.js';

const HTML = readFileSync('index.html', 'utf8').replace(/\r\n/g, '\n');

describe('etiquetaStock', () => {
  it.each([
    [null, 5, 0, 'Sin datos de stock', 'na'],
    [true, 12, 0, '12 disponibles', 'ok'],
    [true, 1, 0, '1 disponible', 'ok'],
    [false, 0, 0, 'Va a backorder', 'bo'],
    [false, 0, 30, 'Va a backorder · 30 en tránsito', 'bo'],
    [true, 0, null, 'Va a backorder', 'bo'],
  ])('%s / %s / %s', (hay, disp, trans, texto, clase) => {
    expect(etiquetaStock(hay, disp, trans)).toEqual({ texto, clase });
  });
});

describe('pedidos en espera: cada vendedor ve solo los suyos', () => {
  const codigo = HTML.match(/function _waitlistParaRol\(arr\)\{[\s\S]*?\n\}\n/)[0];
  const correr = (rol, pure) =>
    new Function(
      'window',
      'userRole',
      'currentUser',
      'assignedVendor',
      'arr',
      `${codigo} return _waitlistParaRol(arr);`
    )({ __phase0: { pure } }, rol, { uid: 'u1' }, 'VENDEDOR UNO', [
      { _id: 'a', assignedVendorUid: 'u1', ownerUid: 'u1' },
      { _id: 'b', assignedVendorUid: 'u2', ownerUid: 'u2' },
    ]).map((w) => w._id);
  const pure = { waitlistVisibility: { filterWaitlistsForVendor } };

  it('filtra al vendedor y no al administrador', () => {
    expect(correr('vendedor', pure)).toEqual(['a']);
    expect(correr('admin', pure)).toEqual(['a', 'b']);
  });

  it('sin la regla cargada no muestra pedidos ajenos', () => {
    expect(correr('vendedor', {})).toEqual([]);
  });

  it('la lista y el contador usan el filtro', () => {
    expect(HTML).toContain('const n = _waitlistParaRol(revisionWaitlist || []).length;');
    expect(HTML).toContain('const arr = _waitlistParaRol(revisionWaitlist || []);');
  });
});
