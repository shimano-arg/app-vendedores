// @ts-check
// Etapa 1 del plan de normalización de BigQuery: baja de objetos sin uso real.
// 1. Cada objeto de la lista de bigquery/etapa1/baja.py tiene su respaldo de producción.
// 2. Ningún archivo vivo del repo vuelve a crear una vista dada de baja: si no, la
//    próxima corrida de ese script la revive (pasó con apply_v_campanias.py y otros).
// 3. Los objetos que se sacaron de la lista por tener uso no vuelven a entrar sin revisión.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const RAIZ = new URL('../../', import.meta.url);
const leer = (/** @type {string} */ ruta) =>
  readFileSync(new URL(ruta, RAIZ), 'utf8').replace(/\r\n/g, '\n');

const LISTA = [
  ...leer('bigquery/etapa1/baja.py').matchAll(
    /\('(shimano_app|firestore_export|wa_agent)', '([a-z0-9_]+)', '(TABLE|VIEW)', '(general|sap_clients)'\)/g
  ),
].map((m) => ({ ds: m[1], nombre: m[2], tipo: m[3], grupo: m[4] }));

// Sacados de la lista del plan el 23/12/2026 (ver bigquery/etapa1/README.md).
const SACADOS = [
  'v_campanias_evolucion_diaria', // Power BI (TABLERO SAR) la actualiza todos los días
  'v_conversion_leads_mensual', // en el modelo de los dos tableros de Power BI
  'v_rendiciones_duplicados', // en el modelo de los dos tableros de Power BI
  'v_inventario_bike_por_warehouse', // en el modelo de TABLERO BIKE SAR
  'bo_snapshot_failures', // registro de fallas de la foto de backorder del bot
  'campaigns_raw_raw_latest', // la extensión de campañas la vuelve a crear
];

/** Archivos de texto del repo donde podría vivir SQL que crea vistas. */
function archivos(/** @type {string} */ dir, /** @type {string[]} */ out = []) {
  for (const n of readdirSync(new URL(dir, RAIZ))) {
    const ruta = `${dir}/${n}`;
    if (/node_modules|^\.|\/\./.test(n)) continue;
    if (statSync(new URL(ruta, RAIZ)).isDirectory()) archivos(ruta, out);
    else if (/\.(sql|py|js|cjs|mjs|ts|sh)$/.test(n)) out.push(ruta);
  }
  return out;
}

describe('etapa 1: baja de objetos sin uso', () => {
  it('la lista tiene los 23 objetos revisados', () => {
    expect(LISTA).toHaveLength(23);
    expect(new Set(LISTA.map((o) => `${o.ds}.${o.nombre}`)).size).toBe(23);
  });

  for (const { ds, nombre, tipo } of LISTA) {
    it(`${ds}.${nombre} tiene respaldo de producción`, () => {
      if (tipo === 'VIEW') {
        const sql = leer(`bigquery/etapa1/respaldo/${ds}.${nombre}.sql`);
        expect(sql).toContain(
          `CREATE OR REPLACE VIEW \`app-vendedores-shimano.${ds}.${nombre}\`\nAS `
        );
      } else {
        expect(leer(`bigquery/etapa1/respaldo/${ds}.${nombre}.ddl.sql`)).toContain(
          `CREATE TABLE \`app-vendedores-shimano.${ds}.${nombre}\``
        );
        const esquema = JSON.parse(leer(`bigquery/etapa1/respaldo/${ds}.${nombre}.schema.json`));
        expect(Array.isArray(esquema) && esquema.length > 0).toBe(true);
      }
    });
  }

  it('los objetos con uso no están en la lista', () => {
    const nombres = LISTA.map((o) => o.nombre);
    for (const n of SACADOS.filter((s) => s !== 'campaigns_raw_raw_latest')) {
      expect(nombres).not.toContain(n);
    }
    expect(
      LISTA.some((o) => o.ds === 'shimano_app' && o.nombre === 'campaigns_raw_raw_latest')
    ).toBe(false);
  });

  it('sap_clients de shimano_app solo se da de baja con la exportación apagada', () => {
    const sap = LISTA.filter((o) => o.ds === 'shimano_app' && o.nombre.startsWith('sap_clients_'));
    expect(sap.map((o) => o.grupo)).toEqual(['sap_clients', 'sap_clients']);
  });

  it('ningún archivo vivo vuelve a crear una vista dada de baja', () => {
    const vistas = LISTA.filter((o) => o.tipo === 'VIEW');
    const permitidos = /^(archive|bigquery\/etapa1|bigquery\/etapa0\/respaldo[^/]*|tests)\//;
    const hallados = [];
    for (const ruta of ['bigquery', 'scripts', 'functions', 'src', 'modern'].flatMap((d) =>
      archivos(d)
    )) {
      if (permitidos.test(ruta)) continue;
      const texto = readFileSync(new URL(ruta, RAIZ), 'utf8');
      for (const { ds, nombre } of vistas) {
        const crea = new RegExp(
          `CREATE\\s+(OR\\s+REPLACE\\s+)?VIEW\\s+\`?(app-vendedores-shimano\\.)?${ds}\\.${nombre}\`?\\s`,
          'i'
        );
        if (crea.test(texto)) hallados.push(`${ruta}: ${ds}.${nombre}`);
      }
    }
    expect(hallados).toEqual([]);
  });
});
