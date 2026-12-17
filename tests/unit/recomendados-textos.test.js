import { describe, expect, it, vi } from 'vitest';
import {
  huellaTexto,
  pedirTexto,
  textoFijo,
  validarTexto,
  vocabulario,
} from '../../functions/core/recomendados-textos-core.js';

const linea = (desc, razones = {}) => ({
  sku: desc,
  desc,
  cantidad: 7,
  precio: 1000,
  importe: 7000,
  puntaje: 50,
  motivo: 'm',
  razones: { recompra: 0, vecinos: 0, temporada: 0, rotacion: 0, ...razones },
});
const LINEAS = [
  linea('REEL SIENNA 4000 FG', { vecinos: 1 }),
  linea('REEL FX 2500', { recompra: 1 }),
  linea('BOLSO BALTICA GRANDE', { vecinos: 0.5 }),
];
const CATALOGO = vocabulario([...LINEAS.map((l) => l.desc), 'REEL NEXAVE 4000', 'CAÑA CATANA']);
const BIEN = 'Los reels Sienna 4000 ya se mueven en la zona, es buen momento.';
const validar = (a, b = 'Sumá el bolso Baltica para completar la vidriera.') =>
  validarTexto({ lineas: [a, b] }, LINEAS, CATALOGO);

describe('validarTexto', () => {
  it('acepta dos líneas respaldadas por el pedido', () => {
    expect(validar(BIEN)).toHaveLength(2);
    expect(validar('Reponé los reels FX 2500, que ya los conoce.')).toHaveLength(2);
  });

  it.each([
    ['una cantidad que no es del modelo', 'Llevá 7 reels Sienna para la zona.'],
    ['un modelo con el número de otro', 'El reel Sienna 2500 camina muy bien.'],
    ['un número suelto al principio', '4000 motivos para llevar el Sienna.'],
    ['una cantidad en letras', 'Seis casas ya trabajan el Sienna 4000.'],
    ['un artículo que no está en el pedido', 'Sumá el Nexave, que sale mucho.'],
    ['otro tipo de artículo', 'Sumá unas cañas para acompañar.'],
    ['un precio', 'El Sienna 4000 sale $ 53.000 nomás.'],
    ['una promesa', 'Te hacemos un descuento en el Sienna 4000.'],
    ['jerga', 'El SKU del Sienna 4000 anda muy bien.'],
    ['un enlace', 'Mirá el Sienna en https://ejemplo.com ahora.'],
    ['una línea larga', `Sienna 4000 ${'muy bueno '.repeat(12)}`],
    ['una línea vacía', ''],
  ])('rechaza %s', (_n, texto) => {
    expect(validar(texto)).toBeNull();
  });

  it.each([null, {}, { lineas: 'x' }, { lineas: [BIEN] }, { lineas: [BIEN, 3] }])(
    'rechaza una respuesta con otra forma: %j',
    (r) => {
      expect(validarTexto(r, LINEAS, CATALOGO)).toBeNull();
    }
  );
});

it('textoFijo cuenta lo que hay y respeta el singular', () => {
  expect(textoFijo(LINEAS)).toEqual([
    'Para reponer: 1 artículo que ya compró.',
    'Para sumar: 2 artículos que ya llevan otras casas.',
  ]);
  expect(textoFijo([LINEAS[1]])).toHaveLength(1);
});

it('la huella cambia con los artículos, no con las cantidades', () => {
  const otras = LINEAS.map((l) => ({ ...l, cantidad: 1, importe: 1000 }));
  expect(huellaTexto(otras)).toBe(huellaTexto(LINEAS));
  expect(huellaTexto(LINEAS.slice(1))).not.toBe(huellaTexto(LINEAS));
});

describe('pedirTexto', () => {
  const respuesta = (texto) => ({
    ok: true,
    json: async () => ({ candidates: [{ content: { parts: [{ text: texto }] } }] }),
  });

  it('manda solo nombres y motivos, y la clave no va en la dirección', async () => {
    const fetch = vi.fn(async () => respuesta('{"lineas":["a","b"]}'));
    expect(await pedirTexto({ fetch, apiKey: 'clave-falsa' }, LINEAS)).toEqual({
      lineas: ['a', 'b'],
    });
    const [url, req] = fetch.mock.calls[0];
    expect(url).not.toContain('clave-falsa');
    const enviado = JSON.parse(JSON.parse(req.body).contents[0].parts[0].text);
    expect(enviado).toHaveLength(3);
    for (const x of enviado) expect(Object.keys(x)).toEqual(['articulo', 'motivo']);
  });

  it('falla si el servicio responde mal o no devuelve JSON', async () => {
    const mal = async () => ({ ok: false, status: 429 });
    await expect(pedirTexto({ fetch: mal, apiKey: 'x' }, LINEAS)).rejects.toThrow('429');
    const roto = async () => respuesta('hola');
    await expect(pedirTexto({ fetch: roto, apiKey: 'x' }, LINEAS)).rejects.toThrow();
  });
});
