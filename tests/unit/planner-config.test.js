// Config del Planner: los cambios quedan en pantalla hasta guardarlos.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const html = readFileSync('index.html', 'utf8');
const desde = html.indexOf('var _plannerCfgState');
const codigo = html.slice(desde, html.indexOf('// v429: sincroniza', desde));
const COLUMNAS = ['lista_espera', 'oferta', 'ordenes', 'facturar', 'cobrado'];

let guardar;
let avisos;
let root;
let ventana;
let api;
/** El código real de index.html, con lo guardado en el formato viejo (`email` suelto). */
function abrir(guardado) {
  root = { innerHTML: '' };
  guardar = vi.fn(async () => {});
  avisos = vi.fn();
  ventana = {};
  api = new Function(
    'plannerResponsablesCache',
    'PLANNER_COLUMNS',
    'plannerShowClosed',
    'escapeHtml',
    'fbDb',
    'alert',
    'document',
    'window',
    `const _plnrEscribirEmail = (...a) => window._plnrEscribirEmail(...a); ${codigo};
     return { dibujar: renderPlannerConfig, llega: (c) => { plannerResponsablesCache = c; renderPlannerConfig(); } };`
  )(
    guardado,
    COLUMNAS.map((key) => ({ key, label: key })),
    false,
    (x) => x,
    { doc: (ruta) => ({ set: (d) => guardar(ruta, d) }) },
    avisos,
    { getElementById: () => root, querySelector: () => null },
    ventana
  );
  api.dibujar();
}
const base = () => ({
  ...Object.fromEntries(
    COLUMNAS.map((c) => [c, { email: `${c}@example.com`, notifyOnEnter: false }])
  ),
  facturar: { email: 'facturar@example.com', notifyOnEnter: true, notifyVdiPartner: false },
});
/** Lo que se ve de una columna. */
const ver = (col) => {
  const html = root.innerHTML;
  const nombre = (c) => html.indexOf(`>${c}</span>`);
  const sig = COLUMNAS[COLUMNAS.indexOf(col) + 1];
  const t = html.slice(nombre(col), sig ? nombre(sig) : html.indexOf('savePlannerResponsables'));
  return {
    avisa: /type="checkbox" checked onchange="_plnrToggleNotify/.test(t),
    vdi: /type="checkbox" checked onchange="_plnrToggleVdi/.test(t),
    emails: [...t.matchAll(/>([^<>\s]+@[^<>\s]+)</g)].map((m) => m[1]),
    texto: t.match(/value="([^"]*)" oninput/)[1],
  };
};
const enter = (col, value) =>
  ventana._plnrAddEmailOnEnter({ key: 'Enter', preventDefault() {}, target: { value } }, col);
const guardado = () => guardar.mock.calls[0][1];

beforeEach(() => abrir(base()));

describe('Config del Planner', () => {
  it('prender y apagar un interruptor queda en pantalla y se guarda', async () => {
    ventana._plnrToggleNotify('lista_espera', true);
    ventana._plnrToggleNotify('facturar', false);
    ventana._plnrToggleVdi('facturar', true);
    expect(ver('lista_espera').avisa).toBe(true);
    expect(ver('facturar')).toMatchObject({ avisa: false, vdi: true });
    await ventana.savePlannerResponsables();
    expect(guardar.mock.calls[0][0]).toBe('app_config/planner_responsables');
    expect(guardado().lista_espera).toMatchObject({ notifyOnEnter: true });
    expect(guardado().facturar).toMatchObject({ notifyOnEnter: false, sendToVdi: true });
    expect(guardado().oferta).toMatchObject({
      notifyOnEnter: false,
      emails: ['oferta@example.com'],
    });
  });

  it('agregar y quitar emails queda en pantalla y se guarda', async () => {
    enter('oferta', ' Nuevo@Example.com ');
    expect(ver('oferta')).toMatchObject({
      emails: ['oferta@example.com', 'nuevo@example.com'],
      texto: '',
    });
    ventana._plnrRemoveEmail('oferta', 0);
    expect(ver('oferta').emails).toEqual(['nuevo@example.com']);
    await ventana.savePlannerResponsables();
    expect(guardado().oferta).toMatchObject({
      emails: ['nuevo@example.com'],
      email: 'nuevo@example.com',
    });
  });

  it('guarda el email escrito aunque no se haya apretado Enter', async () => {
    ventana._plnrEscribirEmail('ordenes', 'otro@example.com');
    ventana._plnrToggleNotify('lista_espera', true);
    expect(ver('ordenes').texto).toBe('otro@example.com');
    await ventana.savePlannerResponsables();
    expect(guardado().ordenes.emails).toEqual(['ordenes@example.com', 'otro@example.com']);
  });

  it('un email mal escrito avisa y no guarda', async () => {
    ventana._plnrEscribirEmail('ordenes', 'sin-arroba');
    await ventana.savePlannerResponsables();
    expect(guardar).not.toHaveBeenCalled();
    expect(avisos).toHaveBeenCalledWith(expect.stringContaining('sin-arroba'));
  });

  it('avisa que hay cambios sin guardar hasta que se guardan', async () => {
    expect(root.innerHTML).not.toContain('Cambios sin guardar');
    ventana._plnrToggleNotify('lista_espera', true);
    expect(root.innerHTML).toContain('Cambios sin guardar');
    await ventana.savePlannerResponsables();
    expect(root.innerHTML).not.toContain('Cambios sin guardar');
    expect(ver('lista_espera').avisa).toBe(true);
  });

  it('si falla al guardar, los cambios siguen en pantalla', async () => {
    guardar.mockRejectedValue(new Error('sin permiso'));
    ventana._plnrToggleNotify('lista_espera', true);
    await ventana.savePlannerResponsables();
    expect(ver('lista_espera').avisa).toBe(true);
    expect(root.innerHTML).toContain('Cambios sin guardar');
    expect(avisos).toHaveBeenCalledWith(expect.stringContaining('sin permiso'));
  });

  it('lo que llega del servidor actualiza la pantalla, sin pisar cambios a medias', () => {
    api.llega({ ...base(), oferta: { emails: ['b@example.com'], notifyOnEnter: true } });
    expect(ver('oferta')).toMatchObject({ avisa: true, emails: ['b@example.com'] });
    ventana._plnrToggleNotify('lista_espera', true);
    api.llega(base());
    expect(ver('lista_espera').avisa).toBe(true);
    expect(ver('oferta').avisa).toBe(true);
  });

  it('no borra otros datos guardados de la columna', async () => {
    ventana._plnrToggleNotify('lista_espera', true);
    await ventana.savePlannerResponsables();
    expect(guardado().facturar.notifyVdiPartner).toBe(false);
  });

  it('mientras no cargó lo guardado, no deja editar', () => {
    abrir(null);
    expect(root.innerHTML).toContain('Cargando');
    expect(root.innerHTML).not.toContain('<input');
  });
});
