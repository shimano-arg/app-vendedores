// @ts-check
// Etapa 0 del plan de normalización de BigQuery: controles estáticos sobre la
// DDL nueva de cada vista. El control con datos se corre aparte (gates/).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const nueva = (/** @type {string} */ vista) =>
  readFileSync(new URL(`../../bigquery/etapa0/nueva/${vista}.sql`, import.meta.url), 'utf8');
const respaldo = (/** @type {string} */ vista) =>
  readFileSync(new URL(`../../bigquery/etapa0/respaldo/${vista}.sql`, import.meta.url), 'utf8');

/** Saca las líneas que agrega el arreglo del error 7 (todas mencionan fecha_cierre). */
const sinError7 = (/** @type {string} */ sql) =>
  sql
    .split('\n')
    .filter((l) => !l.includes('fecha_cierre'))
    .join('\n');
const respaldoError7 = (/** @type {string} */ vista) =>
  readFileSync(
    new URL(`../../bigquery/etapa0/respaldo_error7/${vista}.sql`, import.meta.url),
    'utf8'
  );

/** Nombres de columna de la SELECT final (lo que va después del último FROM latest). */
const columnasFinales = (/** @type {string} */ sql) =>
  [...sql.matchAll(/\bAS\s+([a-z_0-9]+)\s*,?\s*$/gim)].map((m) => m[1]);

describe('error 2: client_applications_view no revive altas borradas', () => {
  const sql = nueva('client_applications_view');

  it('el ROW_NUMBER se calcula sin filtrar DELETE antes', () => {
    const cte = sql.slice(sql.indexOf('ROW_NUMBER'), sql.indexOf(')\nSELECT'));
    expect(cte).not.toMatch(/operation\s*(!=|<>|NOT\s+IN)/i);
  });

  it('el DELETE se descarta después de quedarse con la última versión', () => {
    expect(sql).toMatch(/rn\s*=\s*1\s+AND\s+operation\s*!=\s*'DELETE'/);
  });

  it('mantiene las mismas columnas que producción', () => {
    expect(columnasFinales(sql)).toEqual(columnasFinales(respaldo('client_applications_view')));
  });
});

// Errores 3 y 4: el vendedor se resuelve con la misma regla que v_ventas_lineas
// (vendedor asignado en el alta de la app por código SAP, excepciones por fecha
// y alias), no con el maestro de clientes por id de documento, que nunca coincide.
const REGLA_VENDEDOR =
  /COALESCE\(\s*vo\.vendedor_key_destino\s*,\s*va\.vendedor_key\s*,\s*'SIN_ASIGNAR'\s*\)\s+AS\s+vendedor_key/;
const ALTA_POR_CODIGO_SAP =
  /client_applications_raw_raw_latest[\s\S]*cardCodeSap[\s\S]*assignedVendor|assignedVendor[\s\S]*client_applications_raw_raw_latest/;

for (const vista of ['v_rentabilidad_pesca', 'v_rentabilidad_bike']) {
  describe(`errores 3 y 4: ${vista} toma el vendedor como v_ventas_lineas`, () => {
    const sql = nueva(vista);
    /** Lista de columnas de la SELECT de afuera, sin la expresión del vendedor. */
    const listaExterna = (/** @type {string} */ s) =>
      s
        .slice(0, s.indexOf('FROM (WITH'))
        .replace(/COALESCE\([^)]*\)\s+AS\s+vendedor_key/, 'VENDEDOR');

    it('no usa el maestro de clientes para el vendedor', () => {
      expect(sql).not.toMatch(/client_master_view/);
    });

    it('lee el vendedor del alta de la app por código SAP', () => {
      expect(sql).toMatch(ALTA_POR_CODIGO_SAP);
    });

    it('aplica excepciones por fecha, alias y SIN_ASIGNAR en ese orden', () => {
      expect(sql).toMatch(REGLA_VENDEDOR);
      expect(sql).toMatch(
        /vendedor_overrides`?\s+vo\s+ON\s+vo\.alias_origen\s*=[\s\S]*src\.doc_date\s+BETWEEN\s+vo\.fecha_desde\s+AND\s+vo\.fecha_hasta/
      );
    });

    it('mantiene la misma lista de columnas que producción', () => {
      expect(listaExterna(sql)).toEqual(listaExterna(respaldo(vista)));
    });
  });
}

describe('error 4: v_dim_cliente toma el vendedor como v_ventas_lineas', () => {
  const sql = nueva('v_dim_cliente');

  it('el vendedor no sale del maestro de clientes', () => {
    expect(sql).not.toMatch(/cmv\.vendor\b/);
  });

  it('lee el vendedor del alta de la app por código SAP', () => {
    expect(sql).toMatch(ALTA_POR_CODIGO_SAP);
  });

  it('aplica excepciones vigentes hoy, alias y SIN_ASIGNAR en ese orden', () => {
    expect(sql).toMatch(REGLA_VENDEDOR);
    expect(sql).toMatch(
      /CURRENT_DATE\([^)]*\)\s+BETWEEN\s+vo\.fecha_desde\s+AND\s+vo\.fecha_hasta/
    );
  });

  it('mantiene las mismas columnas que producción', () => {
    expect(columnasFinales(sql)).toEqual(columnasFinales(respaldo('v_dim_cliente')));
  });
});

// Una fila por cliente y joins por las mismas claves que v_ventas_lineas.
const UNA_FILA_POR_CLIENTE =
  /ORDER BY document_id LIMIT 1\)\[SAFE_OFFSET\(0\)\][\s\S]*GROUP BY card_code\)\s+ca\s+ON\s+ca\.card_code\s*=\s*(src|bp)\.card_code/;
const CLAVE_ALIAS =
  /va\s+ON\s+va\.alias\s*=\s*UPPER\(TRIM\((ca\.assigned_vendor_app|b\.vendor_crm)\)\)/;
const CLAVE_EXCEPCION =
  /vo\s+ON\s+vo\.alias_origen\s*=\s*UPPER\(TRIM\((ca\.assigned_vendor_app|b\.vendor_crm)\)\)/;

for (const vista of ['v_rentabilidad_pesca', 'v_rentabilidad_bike', 'v_dim_cliente']) {
  describe(`errores 3 y 4: ${vista} no duplica filas ni cambia de clave`, () => {
    const sql = nueva(vista);
    it('el vendedor del alta queda en una fila por cliente, unida por código SAP', () => {
      expect(sql).toMatch(UNA_FILA_POR_CLIENTE);
    });
    it('alias y excepciones se buscan por el vendedor del alta', () => {
      expect(sql).toMatch(CLAVE_ALIAS);
      expect(sql).toMatch(CLAVE_EXCEPCION);
    });
  });
}

// Mejora de velocidad 1, paso A: v_ventas_lineas lee la tabla con la versión
// actual de cada ficha en lugar de la vista que recorre todo el historial.
const VIGENTE = '`app-vendedores-shimano.shimano_app.client_applications_vigente`';
const LATEST = '`app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`';
const sinMejora1 = (/** @type {string} */ s) => s.split(VIGENTE).join(LATEST);

describe('mejora 1: v_ventas_lineas lee client_applications_vigente', () => {
  const sql = nueva('v_ventas_lineas');
  it('las dos lecturas de fichas usan la tabla vigente', () => {
    expect(sql.split(VIGENTE)).toHaveLength(3);
    expect(sql).not.toContain('client_applications_raw_raw_latest');
  });
  it('el maestro de clientes sigue leyendo su vista (es chica)', () => {
    expect(sql).toContain('client_master_raw_raw_latest');
  });
});

// Error 6: `x NOT IN (..., NULL)` nunca es verdadero, así que la rama de
// respaldo de la provincia (maestro de clientes) no devolvía ninguna fila.
for (const vista of [
  'v_ventas_lineas',
  'v_backorder_dashboard',
  'v_backorder_reconstruido_mensual',
]) {
  describe(`error 6: ${vista} usa la provincia de respaldo del maestro`, () => {
    const sql = nueva(vista);
    it('ningún NOT IN incluye NULL', () => {
      expect(sql).not.toMatch(/NOT\s+IN\s*\((?:'[^']*'|[^)'])*\bNULL\b/i);
    });
    it('la rama del maestro filtra la provincia vacía con IS NOT NULL', () => {
      const rama = sql.slice(sql.indexOf('client_master_raw_raw_latest'));
      expect(rama).toMatch(
        /JSON_VALUE\(data, '\$\.provincia'\) IS NOT NULL\s+AND JSON_VALUE\(data, '\$\.provincia'\) NOT IN \('\(sin provincia\)', ''\)/
      );
    });
    it('las dos ramas (alta y maestro) filtran igual', () => {
      const filtro =
        /IS NOT NULL\s+AND JSON_VALUE\(data, '\$\.provincia'\) NOT IN \('\(sin provincia\)', ''\)/g;
      expect(sql.match(filtro) ?? []).toHaveLength(2);
    });
    it('el resto de la vista no cambia', () => {
      const sinFiltro = (/** @type {string} */ s) =>
        s.replace(/\s*AND JSON_VALUE\(data, '\$\.provincia'\)[^\n]*/g, '');
      expect(sinFiltro(sinMejora1(sinError7(sql))).replace(/\r/g, '')).toEqual(
        sinFiltro(respaldo(vista)).replace(/\r/g, '')
      );
    });
  });
}

// Error 9: dim_intercompany tiene que listar todas las empresas del grupo que
// existen como socio en SAP; si falta una, su deuda cuenta como comercial.
describe('error 9: dim_intercompany completa', () => {
  const sql = nueva('dim_intercompany');
  const codigos = (/** @type {string} */ s) =>
    [...s.matchAll(/STRUCT\('([A-Z0-9]+)'/g)].map((m) => m[1]);

  it('incluye las 6 empresas del grupo que faltaban', () => {
    for (const c of ['CSBE0001', 'CSCH0001', 'CSLA0001', 'CSMX0001', 'CSNAB001', 'CSPL0002']) {
      expect(codigos(sql)).toContain(c);
    }
  });

  it('conserva las 7 de producción, sin repetidos', () => {
    const viejos = codigos(respaldo('dim_intercompany'));
    expect(viejos).toHaveLength(7);
    for (const c of viejos) expect(codigos(sql)).toContain(c);
    expect(new Set(codigos(sql)).size).toBe(codigos(sql).length);
    expect(codigos(sql)).toHaveLength(13);
  });

  it('cobranzas_bike.sql (que también la crea) tiene la misma lista', () => {
    const cobranzas = readFileSync(
      new URL('../../bigquery/cobranzas_bike.sql', import.meta.url),
      'utf8'
    );
    const bloque = cobranzas.slice(cobranzas.indexOf('shimano_app.dim_intercompany`'));
    expect(codigos(bloque.slice(0, bloque.indexOf(']);')))).toEqual(codigos(sql));
  });

  it('mantiene las columnas card_code y card_name', () => {
    expect(sql).toMatch(/SELECT card_code, card_name FROM UNNEST/);
    expect(sql).toMatch(/STRUCT\('[^']+'\s+AS card_code,\s*'[^']+'\s+AS card_name\)/);
  });
});

// Error 10: en pesca, un producto sin familia en el maestro se rotulaba
// "NO PESCA / S.C." (el rótulo de bike y de lo que no es pesca). Pasa a
// "SIN FAMILIA", que se agrega a v_dim_familia para que la relación no quede huérfana.
describe('error 10: familia vacía de pesca', () => {
  const producto = nueva('v_dim_producto');
  const familia = nueva('v_dim_familia');
  const cte = (/** @type {string} */ s, /** @type {string} */ nombre) =>
    s.slice(s.indexOf(`${nombre} AS (`), s.indexOf('\n),', s.indexOf(`${nombre} AS (`)));

  it('pesca rotula la familia vacía como SIN FAMILIA', () => {
    expect(cte(producto, 'pesca')).toMatch(
      /COALESCE\(NULLIF\(TRIM\(i\.familia_norm\), ''\), 'SIN FAMILIA'\) AS familia/
    );
    expect(cte(producto, 'pesca')).not.toMatch(/NO PESCA/);
  });

  it('bike y los productos sin maestro no cambian', () => {
    expect(cte(producto, 'pesca')).toMatch(/^pesca AS \(/);
    expect(cte(producto, 'bike')).toMatch(/^bike AS \(/);
    expect(producto.indexOf('huerfanos AS (')).toBeGreaterThan(0);
    expect(cte(producto, 'bike')).toEqual(cte(respaldo('v_dim_producto'), 'bike'));
    expect(producto.slice(producto.indexOf('huerfanos AS ('))).toEqual(
      respaldo('v_dim_producto').slice(respaldo('v_dim_producto').indexOf('huerfanos AS ('))
    );
  });

  it("v_dim_familia agrega ('SIN FAMILIA', 98) y conserva las demás", () => {
    expect(familia).toMatch(/STRUCT\('SIN FAMILIA',\s*98\)/);
    for (const f of ['REEL', 'CAÑAS', 'LINEAS', 'FG', 'COMBO', 'NO PESCA / S.C.'])
      expect(familia).toContain(`'${f}'`);
  });
});

// Error 7: la reconstrucción mensual del backorder contaba como pendiente para
// siempre toda línea de oferta cerrada sin pasar entera a orden de venta. Una
// línea cerrada deja de estar pendiente desde su fecha de cierre (la última
// modificación de la oferta, porque SAP no guarda una fecha de cierre).
describe('error 7: v_backorder_reconstruido_mensual descuenta las ofertas cerradas', () => {
  const sql = nueva('v_backorder_reconstruido_mensual');
  const antes = respaldoError7('v_backorder_reconstruido_mensual');
  const cte = (/** @type {string} */ s, /** @type {string} */ nombre) =>
    s.slice(s.indexOf(`${nombre} AS (`), s.indexOf('\n),', s.indexOf(`${nombre} AS (`)));

  it('cada línea de oferta sabe si está cerrada y desde cuándo', () => {
    expect(cte(sql, 'sq_lineas')).toMatch(
      /IF\(q\.document_status = 'bost_Close' OR JSON_VALUE\(line, '\$\.LineStatus'\) = 'bost_Close',\s*q\.update_date, NULL\)\s+AS fecha_cierre,/
    );
  });

  it('a fin de mes solo cuentan las líneas abiertas o cerradas después', () => {
    expect(cte(sql, 'pendiente_linea')).toMatch(
      /ON s\.sq_doc_date <= m\.mes_fin\s+AND \(s\.fecha_cierre IS NULL OR s\.fecha_cierre > m\.mes_fin\)/
    );
  });

  it('solo agrega líneas: el resto queda igual a producción', () => {
    expect(sinError7(sql).replace(/\r/g, '')).toEqual(antes.replace(/\r/g, ''));
  });

  it('las columnas de salida no cambian', () => {
    const selectFinal = (/** @type {string} */ s) => s.slice(s.lastIndexOf('\nSELECT'));
    expect(columnasFinales(selectFinal(sql))).toEqual(columnasFinales(selectFinal(antes)));
    expect(columnasFinales(selectFinal(sql))).toContain('pendiente_ars');
  });
});

// Error 8: v_deuda_facturas_detalle dejaba afuera deuda real: una lista fija de
// vendedores (sin PACHI ni DIEGO), solo clientes con alta en la app (INNER JOIN)
// y sin restar las notas de crédito abiertas. Las empresas del grupo siguen afuera.
describe('error 8: v_deuda_facturas_detalle toma toda la deuda abierta', () => {
  const sql = nueva('v_deuda_facturas_detalle');
  /**
   * Nombre de cada columna de una lista de SELECT: el alias si tiene, si no lo que
   * sigue al último punto. Separa por las comas que no están entre paréntesis.
   */
  const nombres = (/** @type {string} */ lista) => {
    const sinComentarios = lista.replace(/--[^\n]*/g, '');
    /** @type {string[]} */
    const items = [];
    let nivel = 0;
    let actual = '';
    for (const c of sinComentarios) {
      if (c === '(') nivel++;
      if (c === ')') nivel--;
      if (c === ',' && nivel === 0) {
        items.push(actual);
        actual = '';
      } else actual += c;
    }
    items.push(actual);
    return items
      .map((x) => x.trim())
      .filter(Boolean)
      .map((x) => x.match(/\bAS\s+([a-z_0-9]+)$/i)?.[1] ?? (x.split('.').pop() ?? '').trim());
  };
  /** Columnas de la SELECT de adentro, en orden (la de afuera las toma con src.*). */
  const columnasDeAdentro = (/** @type {string} */ s) => {
    const t = s.replace(/\r/g, '');
    const ini = t.lastIndexOf('\nSELECT\n') + '\nSELECT\n'.length;
    return nombres(t.slice(ini, t.indexOf('\nFROM ', ini)));
  };
  /** Columnas que agrega la SELECT de afuera después de src.*. */
  const columnasDeAfuera = (/** @type {string} */ s) =>
    nombres(s.slice(s.indexOf('SELECT src.*,') + 'SELECT src.*,'.length, s.indexOf(' FROM (WITH')));
  const ADENTRO = [
    'assigned_vendor',
    'card_code',
    'cliente_display',
    'cliente_titular',
    'cliente_fantasia',
    'doc_num',
    'doc_entry',
    'doc_date',
    'doc_due_date',
    'dias_vencido',
    'doc_total_ars',
    'paid_to_date_ars',
    'saldo_ars',
    'estado',
    'sap_sales_person_code',
    '_sync_timestamp',
  ];
  const AFUERA = [
    'vendedor_key',
    'cliente_key',
    'tc_usd',
    'doc_total_usd',
    'paid_to_date_usd',
    'saldo_usd',
  ];

  it('sin lista fija de vendedores', () => {
    expect(sql).not.toMatch(/assigned_vendor\s+IN\s*\(/i);
    expect(sql).not.toMatch(/'GONZALO DE LA ROSA'/);
  });

  it('las facturas de clientes sin alta en la app no se pierden', () => {
    expect(sql).toMatch(/LEFT JOIN clientes_app ca USING \(card_code\)/);
    expect(sql).not.toMatch(/INNER JOIN clientes_app/);
  });

  it('las empresas del grupo quedan afuera con NOT EXISTS sobre dim_intercompany', () => {
    expect(sql).toMatch(
      /NOT EXISTS \(\s*SELECT 1 FROM `app-vendedores-shimano\.shimano_app\.dim_intercompany` ic\s+WHERE ic\.card_code = d\.card_code\s*\)/
    );
  });

  it('las notas de crédito abiertas entran con saldo negativo y su propio estado', () => {
    const nc = sql.slice(sql.indexOf('notas_credito_abiertas AS ('));
    expect(nc).toMatch(/FROM `app-vendedores-shimano\.shimano_app\.sap_credit_notes_raw` nc/);
    expect(nc).toMatch(/nc\.document_status = 'bost_Open'\s+AND nc\.cancelled = 'tNO'/);
    expect(nc).toMatch(
      /-\(SAFE_CAST\(nc\.doc_total AS FLOAT64\) - COALESCE\(SAFE_CAST\(nc\.paid_to_date AS FLOAT64\), 0\)\) AS saldo_ars/
    );
    expect(sql).toMatch(/WHEN d\.es_nota_credito THEN 'NOTA DE CREDITO'/);
  });

  it('el vendedor sale con la misma regla que v_ventas_lineas', () => {
    expect(sql).toMatch(
      /COALESCE\(vo\.vendedor_key_destino, va\.vendedor_key, 'SIN_ASIGNAR'\) AS vendedor_key/
    );
    expect(sql).toMatch(
      /LEFT JOIN `app-vendedores-shimano\.shimano_app\.vendedor_overrides` vo ON vo\.alias_origen = UPPER\(TRIM\(src\.assigned_vendor\)\) AND src\.doc_date BETWEEN vo\.fecha_desde AND vo\.fecha_hasta/
    );
  });

  it('las columnas de salida no cambian, en el mismo orden', () => {
    const antes = respaldo('v_deuda_facturas_detalle');
    expect(columnasDeAdentro(antes)).toEqual(ADENTRO);
    expect(columnasDeAdentro(sql)).toEqual(ADENTRO);
    expect(columnasDeAfuera(antes)).toEqual(AFUERA);
    expect(columnasDeAfuera(sql)).toEqual(AFUERA);
  });
});

describe('cartera: v_cartera_vendor resta las notas de crédito', () => {
  const deuda = (/** @type {string} */ sql) =>
    (sql.match(/deuda_agg AS \(([\s\S]*?)\n\)/)?.[1] ?? '').replace(/--[^\n]*/g, '');
  const cartera = readFileSync(
    new URL('../../bigquery/etapa0/nueva/v_cartera_vendor.sql', import.meta.url),
    'utf8'
  );

  it('suma todos los saldos, sin descartar los negativos', () => {
    expect(deuda(cartera)).toMatch(/SUM\(saldo_ars\) AS deuda_abierta/);
    expect(deuda(cartera)).not.toMatch(/\bWHERE\b/i);
  });

  it('el resto de la vista es igual a producción', () => {
    const vieja = readFileSync(
      new URL('../../bigquery/etapa0/respaldo/v_cartera_vendor.sql', import.meta.url),
      'utf8'
    );
    expect(deuda(vieja)).toMatch(/WHERE saldo_ars > 0/);
    const resto = (/** @type {string} */ sql) => sql.replace(/deuda_agg AS \([\s\S]*?\n\)/, '');
    expect(resto(cartera)).toBe(resto(vieja));
  });
});

describe('error 5: v_conversion_leads_mensual cuenta cada cliente una sola vez', () => {
  const vista = 'v_conversion_leads_mensual';
  const sinComentarios = (/** @type {string} */ sql) => sql.replace(/--[^\n]*/g, '');
  const cuentaPorPrimerCodigo = (/** @type {string} */ sql) =>
    /DATE_TRUNC\(DATE\(MIN\(timestamp\)\), MONTH\)[\s\S]*?GROUP BY document_id\s*\)/.test(sql) &&
    !/old_data/.test(sinComentarios(sql));
  const selectFinal = (/** @type {string} */ sql) => sql.slice(sql.lastIndexOf('\nSELECT\n'));

  it('usa el primer evento con código y no depende de old_data', () => {
    expect(cuentaPorPrimerCodigo(nueva(vista))).toBe(true);
    expect(cuentaPorPrimerCodigo(respaldo(vista))).toBe(false);
  });

  it('no cambia las columnas, sus nombres ni su orden', () => {
    expect(selectFinal(nueva(vista))).toBe(selectFinal(respaldo(vista)));
  });
});
