#!/usr/bin/env node
// Control del diseño: abre Cartera vieja y nueva con los mismos datos y compara
// las capturas byte a byte (mismo Chrome = mismo PNG si los píxeles son iguales),
// el texto visible y el Excel.
//
//   firebase emulators:start --project demo-app-vendedores --only firestore,auth
//   BUILD_ENV=staging node scripts/pages/build-pages-site.mjs <fuera-del-repo>/sitio
//   node scripts/migracion/comparar-cartera.mjs <sitioViejo> <sitioNuevo> <salida> [vieja|nueva]
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import * as N from './cartera-navegador.mjs';

const ExcelJS = createRequire(new URL('../../functions/package.json', import.meta.url))('exceljs');
const [dirViejo, dirNuevo, salida, modoB = 'nueva'] = process.argv.slice(2);
if (!salida) {
  console.error('Uso: comparar-cartera.mjs <sitioViejo> <sitioNuevo> <salida> [vieja|nueva]');
  process.exit(2);
}
mkdirSync(salida, { recursive: true });

const elegir = async (p, v) => {
  await p.waitForFunction((x) => [...document.querySelector('#cartera-vendor-select').options].some((o) => o.value === x), {}, v);
  await p.select('#cartera-vendor-select', v);
};
const buscar = async (p, t) => {
  await p.evaluate(() => {
    const i = document.querySelector('#cartera-search');
    i.focus();
    i.select();
  });
  await p.keyboard.press('Backspace');
  if (t) await p.keyboard.type(t);
  await new Promise((r) => setTimeout(r, 650));
};
const tarjeta = (p, i) =>
  p.evaluate((n) => document.querySelectorAll('#cartera-kpis .cartera-kpi')[n].click(), i);
const columna = (p, i) =>
  p.evaluate((n) => document.querySelectorAll('#cartera-table thead th')[n].click(), i);

async function recorrer(chrome, url, usuarios, tamano, react) {
  const pasos = new Map();
  let p;
  // Dos capturas seguidas iguales: ya no se mueve nada (la app anima al abrir).
  const quieta = async () => {
    let antes = Buffer.from(await p.screenshot());
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 60));
      const ahora = Buffer.from(await p.screenshot());
      if (ahora.equals(antes)) return ahora;
      antes = ahora;
    }
    throw new Error('la pantalla no se queda quieta');
  };
  const foto = async (nombre) => {
    // El foco dibuja un borde: se saca salvo en la prueba del buscador.
    await p.evaluate(() => document.activeElement?.blur());
    await p.mouse.move(0, 0);
    const texto = await p.evaluate(() => document.querySelector('#cartera-modal').innerText);
    const png = await quieta();
    // El final de la lista, para comparar también lo que queda abajo.
    await p.evaluate(() => {
      for (const e of document.querySelectorAll('#cartera-modal, #cartera-modal *')) {
        if (e.scrollHeight > e.clientHeight) e.scrollTop = e.scrollHeight;
      }
    });
    const abajo = await quieta();
    await p.evaluate(() => {
      for (const e of document.querySelectorAll('#cartera-modal, #cartera-modal *')) e.scrollTop = 0;
    });
    pasos.set(nombre, { png, abajo, texto });
  };
  const errores = [];
  const como = async (usuario, f) => {
    const contexto = await chrome.createBrowserContext();
    const r = await N.entrar(contexto, url, usuario, tamano);
    p = r.pagina;
    if (react) await N.guardarReact(p);
    try {
      await f();
      errores.push(...r.errores.filter((e) => /cartera|react/i.test(e)));
    } finally {
      await contexto.close();
    }
  };
  let excel;
  let nueva = false;

  await como(usuarios.admin, async () => {
    await N.abrir(p);
    await p.waitForFunction(() => document.querySelector('#cartera-vendor-select').options.length > 1);
    await foto('sin elegir');
    nueva = await p.evaluate(() => Boolean(window.__carteraReact));
    await elegir(p, 'SANTIAGO ESTEBAN');
    await N.lista(p);
    await foto('cartera completa');
    for (let i = 1; i < 6; i++) {
      await tarjeta(p, i);
      await foto(`filtro ${i}`);
    }
    await tarjeta(p, 0);
    for (const i of [0, 3, 4, 5, 6, 7]) {
      await columna(p, i);
      await foto(`orden columna ${i}`);
      await columna(p, i);
      await foto(`orden columna ${i} invertido`);
    }
    await buscar(p, 'INVENTADO 6-1');
    await foto('buscador');
    await tarjeta(p, 2);
    await foto('buscador y filtro');
    excel = await p.evaluate(async () => {
      let blob;
      const original = URL.createObjectURL;
      URL.createObjectURL = (b) => {
        blob = b;
        return original.call(URL, b);
      };
      let nombre;
      HTMLAnchorElement.prototype.click = function () {
        nombre = this.download;
      };
      document.querySelector('#cartera-export-btn').click();
      for (let i = 0; i < 100 && !nombre; i++) await new Promise((r) => setTimeout(r, 100));
      return { nombre, bytes: [...new Uint8Array(await blob.arrayBuffer())] };
    });
    await buscar(p, 'no existe nadie así');
    await foto('sin resultados');
    await elegir(p, 'PACHI');
    await N.lista(p);
    await foto('otro vendedor');
    await p.evaluate(() => document.querySelector('.cartera-close').click());
    const cerrado = await p.evaluate(() => !document.querySelector('#cartera-modal').classList.contains('open'));
    if (!cerrado) errores.push('la cruz no cierra');
    await N.abrir(p);
    await N.lista(p);
    await foto('reabierta');
    await elegir(p, '');
    await foto('sin elegir otra vez');
  });
  await como(usuarios.vendedor, async () => {
    await N.abrir(p);
    await N.lista(p);
    await foto('vendedor');
  });
  await como(usuarios.vendedor, async () => {
    await p.evaluate(() => {
      const { prototype } = window.firebase.firestore.DocumentReference;
      const original = prototype.get;
      prototype.get = function (...a) {
        return this.path.startsWith('cartera_vendor/') ? new Promise(() => {}) : original.apply(this, a);
      };
    });
    await N.abrir(p);
    await p.waitForFunction(() => document.querySelector('#cartera-loading').style.display === 'block');
    await foto('cargando');
  });
  await como(usuarios.sinfoto, async () => {
    await N.abrir(p);
    await p.waitForFunction(() => /Sin cartera/.test(document.querySelector('#cartera-empty').textContent));
    await foto('vendedor sin foto');
  });
  await como(usuarios.vendedor, async () => {
    // Una cartera ajena pedida a la fuerza: la rechazan las reglas.
    await p.evaluate(() => {
      window.assignedVendor = 'PACHI';
    });
    await N.abrir(p);
    await p.waitForFunction(() => /Error cargando/.test(document.querySelector('#cartera-empty').textContent));
    await foto('error');
  });
  return { pasos, excel, errores, nueva };
}

async function leerExcel({ nombre, bytes }) {
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(Buffer.from(bytes));
  const hoja = libro.getWorksheet('Cartera');
  const celdas = [];
  hoja.eachRow({ includeEmpty: true }, (fila, n) => {
    fila.eachCell({ includeEmpty: true }, (c) => {
      celdas.push([c.address, c.value, c.numFmt, c.font, c.fill, c.alignment]);
    });
    celdas.push([n, fila.height]);
  });
  return JSON.stringify([nombre, celdas, hoja.columns.map((c) => c.width), hoja.model.merges]);
}

const t0 = Date.now();
const usuarios = await N.prepararDatos();
const interruptor = (react) =>
  N.sembrar('app_config/feature_flags', { cartera_react_enabled: react ? Object.values(usuarios).map((u) => u.uid) : false });
const chrome = await N.abrirChrome();
let fallas = 0;
let comparadas = 0;
const decir = (ok, t) => {
  if (!ok) fallas++;
  console.log(`${ok ? 'igual    ' : 'DISTINTO '} ${t}`);
};
try {
  const corridas = {};
  for (const [lado, dir, react] of [
    ['vieja', dirViejo, false],
    ['nueva', dirNuevo, modoB === 'nueva'],
  ]) {
    await interruptor(react);
    const sitio = await N.servir(dir);
    corridas[lado] = Object.fromEntries(
      await Promise.all(
        Object.entries(N.TAMANOS).map(async ([t, v]) => [t, await recorrer(chrome, sitio.url, usuarios, v, react)])
      )
    );
    sitio.cerrar();
    for (const r of Object.values(corridas[lado])) {
      if (r.nueva !== react) throw new Error(`${lado}: se abrió la pantalla equivocada`);
      for (const e of r.errores) decir(false, `${lado}: error en la página: ${e}`);
    }
  }
  for (const t of Object.keys(N.TAMANOS)) {
    const [a, b] = [corridas.vieja[t], corridas.nueva[t]];
    for (const [paso, x] of a.pasos) {
      const y = b.pasos.get(paso);
      const ok = Boolean(y) && x.png.equals(y.png) && x.abajo.equals(y.abajo) && x.texto === y.texto;
      comparadas += 2;
      decir(ok, `${t} · ${paso}`);
      const base = join(salida, `${t} ${paso}`.replaceAll(' ', '-'));
      writeFileSync(`${base}.nueva.png`, y.png);
      if (!ok) {
        writeFileSync(`${base}.vieja.png`, x.png);
        writeFileSync(`${base}.vieja-abajo.png`, x.abajo);
        writeFileSync(`${base}.nueva-abajo.png`, y.abajo);
        if (x.texto !== y.texto) console.log('  texto distinto:', JSON.stringify([x.texto.slice(0, 400), y.texto.slice(0, 400)]));
      }
    }
    const [ea, eb] = await Promise.all([leerExcel(a.excel), leerExcel(b.excel)]);
    decir(ea === eb && ea.length > 1000, `${t} · Excel (${a.excel.nombre})`);
  }
} finally {
  await chrome.close();
}
console.log(`${comparadas} capturas comparadas, ${fallas} diferencias, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
process.exit(fallas ? 1 : 0);
