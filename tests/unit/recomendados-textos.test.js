import { describe, expect, it, vi } from 'vitest';
import {
  huellaTexto,
  pedirTexto,
  textoFijo,
  validarTexto,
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
const REPONER = 'Ya trabaja el reel FX 2500: buen momento para reponerlo.';
const SUMAR = 'Puede sumar el Sienna 4000 y el bolso Baltica, que llevan otras casas de la zona.';
const validar = (a = REPONER, b = SUMAR) => validarTexto({ lineas: [a, b] }, LINEAS);

describe('validarTexto', () => {
  it('acepta una línea por grupo, respaldada por el pedido', () => {
    expect(validar()).toEqual([REPONER, SUMAR]);
    const soloReponer = [LINEAS[1]];
    expect(validarTexto({ lineas: [REPONER] }, soloReponer)).toEqual([REPONER]);
    expect(validarTexto({ lineas: [REPONER, SUMAR] }, soloReponer)).toBeNull();
  });

  it.each([
    ['una cantidad que no es del modelo', 'Puede sumar 7 reels Sienna.'],
    ['un modelo con el número de otro', 'Puede sumar el reel Sienna 2500.'],
    ['un número suelto al principio', '4000 opciones para sumar el Sienna.'],
    ['una cantidad en letras', 'Seis casas ya trabajan el Sienna 4000.'],
    ['un artículo que no está en el pedido', 'Puede sumar el Nexave.'],
    ['otro tipo de artículo', 'Puede sumar cañas para acompañar el Sienna.'],
    ['algo para reponer como si fuera nuevo', 'Puede sumar el reel FX.'],
    ['un precio', 'El Sienna 4000 sale $ 53.000 nomás.'],
    ['una promesa', 'Con descuento puede sumar el Sienna 4000.'],
    ['jerga', 'El SKU del Sienna 4000 es buena opción.'],
    ['un enlace', 'Puede sumar el Sienna en https://ejemplo.com'],
    ['una línea larga', `Sienna 4000 ${'buena opción '.repeat(12)}`],
    ['una línea vacía', ''],
    ['una línea que no nombra ningún artículo', 'Buen momento para sumar variedad.'],
    // Salieron en la primera corrida real.
    ['hablarle como a un pescador', 'Sumá el reel Sienna para tus salidas.'],
    ['otra forma de hablar', 'Reponed el reel Sienna.'],
    ['una marca mal escrita', 'Puede sumar el Siena y el bolso Baltica.'],
    ['una novedad inventada', 'Llegó el reel Sienna 4000 para sumar.'],
    ['una seguridad inventada', 'Reposición asegurada con el Sienna 4000.'],
  ])('rechaza %s', (_n, texto) => {
    expect(validar(undefined, texto)).toBeNull();
  });

  it.each([null, {}, { lineas: 'x' }, { lineas: [REPONER] }, { lineas: [REPONER, 3] }])(
    'rechaza una respuesta con otra forma: %j',
    (r) => {
      expect(validarTexto(r, LINEAS)).toBeNull();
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

  it('manda solo nombres por grupo, y la clave no va en la dirección', async () => {
    const fetch = vi.fn(async () => respuesta('{"lineas":["a","b"]}'));
    expect(await pedirTexto({ fetch, apiKey: 'clave-falsa' }, LINEAS)).toEqual({
      lineas: ['a', 'b'],
    });
    const [url, req] = fetch.mock.calls[0];
    expect(url).not.toContain('clave-falsa');
    const enviado = JSON.parse(JSON.parse(req.body).contents[0].parts[0].text);
    expect(enviado).toEqual({
      reponer: ['REEL FX 2500'],
      sumar: ['REEL SIENNA 4000 FG', 'BOLSO BALTICA GRANDE'],
    });
  });

  it('falla si el servicio responde mal o no devuelve JSON', async () => {
    const mal = async () => ({ ok: false, status: 429 });
    await expect(pedirTexto({ fetch: mal, apiKey: 'x' }, LINEAS)).rejects.toThrow('429');
    const roto = async () => respuesta('hola');
    await expect(pedirTexto({ fetch: roto, apiKey: 'x' }, LINEAS)).rejects.toThrow();
  });
});
