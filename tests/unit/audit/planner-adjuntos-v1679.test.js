// Planner: el selector se vacía al instante; los archivos igual se suben.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';

const html = readFileSync(resolve(__dirname, '../../../index.html'), 'utf8');
const desde = html.indexOf('async function handlePlannerAttachmentUpload(');
const codigo = html.slice(desde, html.indexOf('async function deletePlannerAttachment(', desde));

it('sube el archivo aunque el selector se vacíe después de elegirlo', async () => {
  const update = vi.fn(async () => {});
  const ref = { get: async () => ({ data: () => ({}) }), update };
  const put = vi.fn(async () => ({ ref: { getDownloadURL: async () => 'url' } }));
  const firestore = {
    Timestamp: { now: () => 1 },
    FieldValue: { arrayUnion: (...a) => a, serverTimestamp: () => 1 },
  };
  const boton = { textContent: 'Subir archivo' };
  const subir = new Function(
    '_plannerModalPedidoId',
    'plannerPedidosCache',
    'fbDb',
    'firebase',
    'document',
    'alert',
    'renderPlannerModal',
    `${codigo}; return handlePlannerAttachmentUpload;`
  )(
    'p1',
    new Map(),
    { collection: () => ({ doc: () => ref }) },
    { storage: () => ({ ref: () => ({ put }) }), auth: () => ({ currentUser: null }), firestore },
    { getElementById: () => boton },
    vi.fn(),
    vi.fn()
  );
  const files = [{ name: 'prueba.pdf', type: 'application/pdf', size: 10 }];
  const fin = subir(files);
  files.length = 0; // lo que hace el navegador con `this.value = null`
  expect(boton.textContent).toBe('Subiendo…');
  await fin;
  expect(put).toHaveBeenCalledTimes(1);
  expect(update.mock.calls[0][0].plannerAttachments[0].name).toBe('prueba.pdf');
  expect(boton.textContent).toBe('Subir archivo');
});
