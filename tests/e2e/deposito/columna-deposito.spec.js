// Columna Depósito del Planner en un navegador real, con datos inventados.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { expect, test } from '@playwright/test';

const PROYECTO = 'demo-ci';
const BASE = `http://127.0.0.1:8080/v1/projects/${PROYECTO}/databases/(default)/documents`;
const APP = 'http://localhost:8123/';
const VENDEDOR = 'uid-vendedor';
const TIPOS = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
const LIBRERIAS = ['www.gstatic.com', 'unpkg.com', 'cdn.jsdelivr.net'];

const valor = (v) => {
  if (v === null) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(valor) } };
  if (typeof v === 'object') return { mapValue: { fields: campos(v) } };
  return { stringValue: String(v) };
};
const campos = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, valor(v)]));
async function guardar(ruta, datos) {
  const r = await fetch(`${BASE}/${ruta}`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: campos(datos) }),
  });
  if (!r.ok) throw new Error(`${ruta}: ${r.status}`);
}

const DIA = 86400000;
const hace = (dias) => new Date(Date.now() - dias * DIA).toISOString();
const ddmm = (iso) => {
  const t = new Date(Date.parse(iso) - 3 * 3600000).toISOString();
  return `${t.slice(8, 10)}/${t.slice(5, 7)}`;
};
const SALIO = hace(1);
const envio = (remito, estado, x = {}) => ({
  remito,
  estado,
  recibidoEl: hace(3),
  despachadoEl: null,
  entregadoEl: null,
  pendiente: true,
  ...x,
});
const salio = (n) => envio(n, 'despachado', { despachadoEl: SALIO, pendiente: false });
const pedido = (nombre, depositoNur, x = {}) => ({
  clientName: nombre,
  assignedVendorUid: VENDEDOR,
  ownerUid: VENDEDOR,
  ownerVendor: 'VENDEDOR A',
  vendorAssigned: 'VENDEDOR A',
  orderNumber: '100',
  stage: 'confirmed',
  createdAt: hace(0.1),
  firstInvoicedAt: hace(4),
  invoicedAmount: 1000,
  transferidoSAP: { docNum: 9001, orderDocEntry: 5, orderDocNum: 8001 },
  lines: [{ code: 'X1', desc: 'ARTICULO', qty: 1, qtyInvoiced: 1, precio: 1000 }],
  ...(depositoNur && { depositoNur }),
  ...x,
});
const PEDIDOS = {
  pendiente: pedido('PENDIENTE SA', [envio('100001', 'pendiente')]),
  preparado: pedido('PREPARADO SA', [envio('100002', 'preparado')]),
  listo: pedido('LISTO SA', [envio('100003', 'listo_retirar')]),
  varios: pedido('VARIOS SA', [salio('100004'), envio('100005', 'preparado')]),
  pagado: pedido('PAGADO SA', [envio('100006', 'preparado')], {
    paidStatus: 'paid',
    paidAmount: 1000,
  }),
  despachado: pedido('DESPACHADO SA', [salio('100007')]),
  viejo: pedido('OTRO MES SA', [envio('100008', 'preparado')], { createdAt: hace(45) }),
  comun: pedido('COMUN SA', null),
  cobrado: pedido('COBRADO SA', [salio('100009')], { paidStatus: 'paid', paidAmount: 1000 }),
};
const interruptor = (prendido) =>
  guardar('app_config/feature_flags', { planner_deposito_enabled: prendido });
const lectura = (iso) =>
  guardar('app_config/sync_status', { syncs: { depositoNur: { ultimaOk: iso } } });

/** Abre la app local como vendedor, conectada al emulador. */
async function abrir(page, tarjetas = 9) {
  const aProduccion = [];
  await page.route('**/*', async (ruta) => {
    const url = new URL(ruta.request().url());
    if (url.hostname === '127.0.0.1' || LIBRERIAS.includes(url.hostname)) return ruta.continue();
    if (url.origin + '/' !== APP) {
      aProduccion.push(url.hostname);
      return ruta.abort();
    }
    if (url.pathname === '/firebase-config-active.js') {
      // Antes de que la app arranque: emulador en lugar de Firebase real.
      return ruta.fulfill({
        contentType: 'text/javascript',
        body: `window.__FIREBASE_CONFIG__ = { apiKey: 'demo', authDomain: 'demo.test', projectId: '${PROYECTO}', appId: 'demo' };
        (() => {
          const iniciar = firebase.initializeApp.bind(firebase);
          firebase.initializeApp = (c, ...r) => {
            const app = iniciar(c, ...r);
            app.firestore().useEmulator('127.0.0.1', 8080, { mockUserToken: { sub: '${VENDEDOR}' } });
            return app;
          };
        })();`,
      });
    }
    return ruta.continue();
  });
  await page.goto(APP, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__phase0?.pure?.columnStats);
  await page.addStyleTag({ content: '#auth-overlay,#splash{display:none!important}' });
  await page.evaluate((uid) => {
    // biome-ignore lint/security/noGlobalEval: variables sueltas de index.html
    window.eval(`currentUser = { uid: '${uid}', email: 'vendedor@prueba.test' };
      userRole = 'vendedor'; assignedVendor = 'VENDEDOR A'; openPlannerBoardModal();`);
  }, VENDEDOR);
  await expect(page.locator('.planner-card')).toHaveCount(tarjetas);
  return aProduccion;
}
const columna = (page, clave) => page.locator(`.planner-col[data-col="${clave}"]`);
const tarjeta = (page, clave, id) => columna(page, clave).locator(`[data-pedido-id="${id}"]`);

/** Archivos de esta carpeta, solo para esta computadora. */
const servidor = createServer((pedido, respuesta) => {
  const { pathname } = new URL(pedido.url || '/', APP);
  try {
    const cuerpo = readFileSync(join(process.cwd(), pathname === '/' ? 'index.html' : pathname));
    respuesta.writeHead(200, {
      'Content-Type': TIPOS[extname(pathname) || '.html'] || 'text/plain',
    });
    respuesta.end(cuerpo);
  } catch {
    respuesta.writeHead(404).end();
  }
});
test.afterAll(() => servidor.close());

test.beforeAll(async () => {
  await new Promise((listo) => servidor.listen(8123, 'localhost', () => listo(null)));
  await guardar(`roles/${VENDEDOR}`, { role: 'vendedor', assignedVendor: 'VENDEDOR A' });
  for (const [id, p] of Object.entries(PEDIDOS)) await guardar(`pedidos/${id}`, p);
});
test.beforeEach(async () => {
  await interruptor(true);
  await lectura(new Date().toISOString());
});

test('estados, cobro y pedidos de otro mes', async ({ page }, info) => {
  await abrir(page);
  await expect(page.locator('.planner-col')).toHaveCount(6);
  const casos = {
    pendiente: 'Pendiente',
    preparado: 'Preparado',
    listo: 'Listo para retirar',
    varios: 'Preparado',
    viejo: 'Preparado',
  };
  for (const [id, texto] of Object.entries(casos)) {
    await expect(tarjeta(page, 'deposito', id).locator('.planner-badge-nur')).toHaveText(texto);
  }
  await expect(tarjeta(page, 'deposito', 'pagado').locator('.planner-badge-cobro')).toHaveText(
    'Cobrado'
  );
  await expect(columna(page, 'deposito').locator('.planner-col-count')).toHaveText('6');
  await expect(columna(page, 'deposito').locator('.planner-col-subtotal')).toHaveText(/6\.000/);
  await expect(tarjeta(page, 'facturar', 'despachado').locator('.planner-badge-nur')).toHaveText(
    `Despachado ${ddmm(SALIO)}`
  );
  await expect(tarjeta(page, 'cobrado', 'cobrado').locator('.planner-badge-nur')).toHaveCount(0);
  if (info.project.name === 'celular') {
    await page.locator('.m-etapas button', { hasText: 'Depósito' }).tap();
    await expect(columna(page, 'deposito')).toBeVisible();
    await expect(columna(page, 'cobrado')).toBeHidden();
  } else {
    // Las seis entran sin desplazarse hacia el costado.
    const caja = await columna(page, 'cobrado').boundingBox();
    expect((caja?.x ?? 9999) + (caja?.width ?? 0)).toBeLessThanOrEqual(1440);
  }
  await page.screenshot({ path: info.outputPath('tablero.png') });
});

test('el detalle muestra todos los envíos', async ({ page }, info) => {
  await abrir(page);
  if (info.project.name === 'celular') {
    await page.locator('.m-etapas button', { hasText: 'Depósito' }).tap();
  }
  await tarjeta(page, 'deposito', 'varios').click();
  const detalle = page.locator('.planner-envios');
  await expect(detalle).toContainText('Remito 100004');
  await expect(detalle).toContainText(`salió ${ddmm(SALIO)}`);
  await expect(detalle).toContainText('Remito 100005');
  await page.screenshot({ path: info.outputPath('detalle.png') });
});

test('dato viejo', async ({ page }, info) => {
  await lectura(hace(4));
  await abrir(page);
  await expect(tarjeta(page, 'deposito', 'preparado').locator('.planner-badge-nur')).toHaveText(
    /^Preparado · según NUR al \d\d\/\d\d \d\d:\d\d$/
  );
  if (info.project.name === 'celular') {
    await page.locator('.m-etapas button', { hasText: 'Depósito' }).tap();
  }
  await page.screenshot({ path: info.outputPath('viejo.png') });
});

test('apagar en vivo vuelve a cinco columnas, y prender las trae de nuevo', async ({ page }) => {
  await interruptor(false);
  await abrir(page, 8); // el de otro mes no se ve
  await expect(page.locator('.planner-col')).toHaveCount(5);
  await expect(page.locator('.planner-badge-nur')).toHaveCount(0);
  await interruptor(true);
  await expect(page.locator('.planner-col')).toHaveCount(6);
  await interruptor(false);
  await expect(page.locator('.planner-col')).toHaveCount(5);
});

test('no se arrastra ni se suelta en Depósito', async ({ page }, info) => {
  test.skip(info.project.name === 'celular', 'el arrastre es de escritorio');
  await abrir(page);
  await expect(tarjeta(page, 'deposito', 'preparado')).toHaveAttribute('draggable', 'false');
  const avisos = [];
  page.on('dialog', (d) => {
    avisos.push(d.message());
    d.dismiss();
  });
  const datos = await page.evaluateHandle(() => new DataTransfer());
  await tarjeta(page, 'facturar', 'comun').dispatchEvent('dragstart', { dataTransfer: datos });
  await columna(page, 'deposito').dispatchEvent('drop', { dataTransfer: datos });
  expect(avisos).toEqual([
    'La columna Depósito es automática: se llena con lo que informa el depósito de NUR.',
  ]);
  await expect(tarjeta(page, 'facturar', 'comun')).toBeVisible();
});

test('ningún pedido llega a producción', async ({ page }) => {
  const respondidos = [];
  page.on('response', (r) => {
    const h = new URL(r.url()).hostname;
    if (!['localhost', '127.0.0.1', ...LIBRERIAS].includes(h)) respondidos.push(h);
  });
  const cortados = await abrir(page);
  await page.waitForTimeout(2000);
  expect(respondidos).toEqual([]);
  test
    .info()
    .annotations.push({ type: 'cortados', description: [...new Set(cortados)].join(', ') });
  console.log('cortados:', [...new Set(cortados)].join(', ') || 'ninguno');
});
