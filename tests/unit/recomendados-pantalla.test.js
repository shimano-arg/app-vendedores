import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  filtrarPedidos,
  motivoSinPedido,
  textoArmado,
  textoAviso,
  textoObjetivo,
  textoResumen,
} from '../../src/pure/recomendados-vista.js';

const leer = (f) => readFileSync(f, 'utf8');
const INDEX = leer('index.html');

describe('textos y filtros', () => {
  const pedidos = [
    {
      nombre: 'Casa Uno',
      razonSocial: 'Razón Única',
      cardCode: 'C1',
      localidad: 'Norte',
      vendedor: 'ANA',
    },
    { nombre: 'Casa Caña', razonSocial: '', cardCode: 'C2', localidad: 'Sur', vendedor: 'BETO' },
  ];
  it('busca sin acentos, por nombre, razón social o localidad', () => {
    const cods = (q, v = '') => filtrarPedidos(pedidos, q, v).map((p) => p.cardCode);
    expect(cods('unica')).toEqual(['C1']);
    expect(cods('CAÑA sur')).toEqual(['C2']);
    expect(cods('norte', 'BETO')).toEqual([]);
    expect(cods('')).toEqual(['C1', 'C2']);
  });
  it('dice cuándo se armó en hora argentina', () => {
    const iso = '2026-12-15T08:00:00.000Z';
    expect(textoArmado(iso, Date.parse('2026-12-15T20:00:00Z'))).toBe('hoy a las 5:00');
    expect(textoArmado(iso, Date.parse('2026-12-17T02:00:00Z'))).toBe('ayer a las 5:00');
    expect(textoArmado(iso, Date.parse('2026-12-18T12:00:00Z'))).toBe('el 15/12 a las 5:00');
  });
  it('objetivo del mes', () => {
    expect(textoObjetivo(10000000, 4000000)).toBe('Te faltan $ 6.000.000 para tu objetivo del mes');
    expect(textoObjetivo(10, 10)).toBe('Ya llegaste a tu objetivo del mes');
    expect(textoObjetivo(null, 5)).toBe('');
  });
  it('resumen de lo enviado y facturado', () => {
    const r = {
      enviados: 3,
      montoEnviado: 4500000,
      pedidosFacturados: 1,
      facturado: 1500000,
      totalDelMes: 40000000,
    };
    expect(textoResumen(r)).toEqual({
      enviados: '3 pedidos por $ 4.500.000',
      facturado: '$ 1.500.000 de 1 pedido (3,8% de lo facturado)',
    });
    expect(textoResumen({ enviados: 0, facturado: 0 })).toEqual({
      enviados: 'Ninguno todavía',
      facturado: 'Nada todavía',
    });
  });
});

describe('los dos pedidos de un cliente', () => {
  it('dice por qué no se puede abrir', () => {
    expect(motivoSinPedido('historial', true)).toBe('Sin compras desde julio');
    expect(motivoSinPedido('historial', false)).toBe('Nada para reponer hoy');
    expect(motivoSinPedido('zona', true)).toBe('Nada nuevo en la zona');
  });
  it('avisa si es chico y distingue si fue por el stock', () => {
    const p = { total: 400000, minimoArs: 1000000, minimoArticulos: 3, lineas: [1] };
    const chico = { ...p, bajoElMinimo: true, bajoPorStock: false };
    expect(textoAviso(chico)).toBe(
      'Es un pedido chico: no llega a $ 1.000.000. Podés enviarlo igual.'
    );
    expect(textoAviso({ ...chico, bajoPorStock: true })).toBe(
      'Quedó menos stock que a la mañana: el pedido bajó a $ 400.000.'
    );
    expect(textoAviso({ ...p, total: 2000000, bajoElMinimo: false })).toBe(
      'Es un pedido chico: tiene menos de 3 artículos. Podés enviarlo igual.'
    );
    expect(textoAviso({ ...p, bajoElMinimo: false, lineas: [1, 2, 3] })).toBe('');
  });
});

describe('conexión con la app', () => {
  it('el botón va al lado de Pedidos del mes y arranca oculto', () => {
    const desde = INDEX.indexOf('id="pedidos-mes-btn"');
    const hasta = INDEX.indexOf('id="pedidos-recomendados-btn"');
    expect(hasta).toBeGreaterThan(desde);
    expect(INDEX.slice(desde, hasta).match(/<button /g)).toHaveLength(1);
    expect(INDEX).toMatch(/id="pedidos-recomendados-btn"[^>]*display:none/);
  });
  it('el chunk está declarado en los tres lugares', () => {
    const abre = "['openPedidosRecomendados', 'closePedidosRecomendados']";
    expect(leer('build.js')).toContain(`'pedidos-recomendados': ${abre}`);
    expect(leer('src/main.js')).toContain(`installChunkStubs('pedidos-recomendados', ${abre})`);
    expect(leer('sw.js')).toContain("'./chunks/pedidos-recomendados.js'");
  });
  it('la pantalla no lee la base ni manda vendedor o rol', () => {
    const src = leer('src/domains/pedidos-recomendados.js');
    expect(src).not.toMatch(/fbDb|\.collection\(|\.doc\(/);
    expect(src).toContain("pedir({ accion: 'lista' }");
    expect(src).toContain("pedir({ accion: 'detalle', cardCode, tipo }");
  });
  it('sin palabras internas en pantalla', () => {
    const textos = leer('src/domains/pedidos-recomendados.js').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(textos).not.toMatch(/backorder|unificar|score|puntaje|\bSKU\b/i);
  });
});
