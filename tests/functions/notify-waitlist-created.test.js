import { describe, expect, it, vi } from 'vitest';
import {
  buildWaitlistEmail,
  notifyWaitlistCreated,
  rutaExcelValida,
} from '../../functions/core/notify-waitlist-created-core.js';

// Todos los datos son ficticios.
const GERENTE = 'gerente@ejemplo.test';

function armar({ doc = {}, roles = {}, alEsperar, mail, excel } = {}) {
  const docs = {
    'revision_waitlist/w1': {
      ownerUid: 'vde1',
      clientName: 'Cliente Ficticio',
      source: 'crear-manual',
      items: [{ qty: 2 }, { qty: '3' }],
      ...doc,
    },
    'roles/vde1': {
      role: 'vendedor',
      vendor: 'ANA PRUEBA',
      email: 'ana@ejemplo.test',
      internalPartnerUid: 'vdi1',
    },
    'roles/vdi1': { role: 'interno', email: 'interno@ejemplo.test' },
    ...roles,
  };
  const ref = (path) => ({
    path,
    get: async () => ({ exists: !!docs[path], data: () => docs[path] }),
    update: async (c) => {
      if (!docs[path]) throw new Error('not-found');
      Object.assign(docs[path], c);
    },
  });
  const db = {
    doc: ref,
    runTransaction: (fn) =>
      fn({ get: (r) => r.get(), update: (r, c) => void Object.assign(docs[r.path], c) }),
  };
  const enviar = mail || vi.fn(async () => {});
  const sleep = vi.fn(async () => alEsperar?.(docs));
  const bajarExcel = vi.fn(excel || (async () => Buffer.from('xlsx')));
  const log = vi.fn();
  let t = 1_000_000;
  const run = () =>
    notifyWaitlistCreated('w1', {
      db,
      enviar,
      bajarExcel,
      sleep,
      log,
      gerente: GERENTE,
      now: () => (t += 1000),
      serverTimestamp: () => 'TS',
    });
  return { run, docs, enviar, sleep, bajarExcel, log, w: () => docs['revision_waitlist/w1'] };
}

describe('notifyWaitlistCreated', () => {
  it('avisa al gerente y a la pareja interna, y marca el documento', async () => {
    const a = armar();
    expect(await a.run()).toMatchObject({ result: 'enviado' });
    expect(a.enviar).toHaveBeenCalledTimes(1);
    const m = a.enviar.mock.calls[0][0];
    expect(m.to).toEqual([GERENTE, 'interno@ejemplo.test']);
    expect(m.subject).toBe('[Shimano App] ANA cargo un pedido en espera de Cliente Ficticio');
    expect(m.text).toContain('2 SKUs / 5 unidades');
    expect(a.w()).toMatchObject({
      notifiedEmailAt: 'TS',
      notifiedEmailVde: 'ANA',
      notifiedEmailHasAttachment: false,
    });
    expect(a.sleep).not.toHaveBeenCalled();
  });

  it('reconoce al vendedor por su usuario aunque el correo del pedido esté escrito distinto', async () => {
    const a = armar({ doc: { ownerEmail: 'anna.mal.escrito@ejemplo.test' } });
    expect(await a.run()).toMatchObject({ result: 'enviado' });
  });

  it('no avisa dos veces si el evento llega repetido', async () => {
    const a = armar();
    await a.run();
    expect(await a.run()).toMatchObject({ result: 'ya_avisado' });
    expect(a.enviar).toHaveBeenCalledTimes(1);
  });

  it('dos eventos simultáneos mandan un solo mail', async () => {
    const a = armar();
    await Promise.all([a.run(), a.run()]);
    expect(a.enviar).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['interno', { role: 'interno', email: 'x@ejemplo.test' }],
    ['admin', { role: 'admin' }],
    ['sin rol', undefined],
    ['cuenta de pruebas', { role: 'vendedor', vendor: 'X', email: 'pruebas.x@ejemplo.test' }],
  ])('no avisa ni escribe si carga: %s', async (_n, rol) => {
    const a = armar({ roles: { 'roles/vde1': rol } });
    expect(await a.run()).toMatchObject({ result: 'no_corresponde' });
    expect(a.enviar).not.toHaveBeenCalled();
    expect(a.w().notifiedEmailAt).toBeUndefined();
    expect(a.w().notifiedEmailClaimMs).toBeUndefined();
  });

  it('sin pareja interna avisa solo al gerente', async () => {
    const a = armar({ roles: { 'roles/vdi1': undefined } });
    await a.run();
    expect(a.enviar.mock.calls[0][0].to).toEqual([GERENTE]);
  });

  it('no manda el aviso a una pareja que ya no es interna', async () => {
    const a = armar({ roles: { 'roles/vdi1': { role: 'vendedor', email: 'otro@ejemplo.test' } } });
    await a.run();
    expect(a.enviar.mock.calls[0][0].to).toEqual([GERENTE]);
  });

  it('espera el Excel que se sube después y lo adjunta', async () => {
    let n = 0;
    const a = armar({
      doc: { source: undefined },
      alEsperar: (docs) => {
        if (++n === 2)
          Object.assign(docs['revision_waitlist/w1'], {
            sourceExcelPath: 'waitlist-excels/vde1/w1.xlsx',
            sourceExcelName: 'pedido ficticio.xlsx',
          });
      },
    });
    await a.run();
    expect(a.sleep).toHaveBeenCalledTimes(2);
    expect(a.enviar.mock.calls[0][0].attachments).toMatchObject([
      { filename: 'pedido ficticio.xlsx' },
    ]);
    expect(a.w().notifiedEmailHasAttachment).toBe(true);
  });

  it('si el Excel no llega, avisa igual sin adjunto', async () => {
    const a = armar({ doc: { source: undefined } });
    expect(await a.run()).toMatchObject({ result: 'enviado', adjunto: false });
    expect(a.bajarExcel).not.toHaveBeenCalled();
  });

  it('si falla la descarga del Excel, avisa igual sin adjunto', async () => {
    const a = armar({
      doc: { sourceExcelPath: 'waitlist-excels/vde1/w1.xlsx' },
      excel: async () => {
        throw new Error('storage');
      },
    });
    expect(await a.run()).toMatchObject({ result: 'enviado', adjunto: false });
  });

  it('no avisa si la orden se borró mientras esperaba', async () => {
    const a = armar({
      doc: { source: undefined },
      alEsperar: (docs) => delete docs['revision_waitlist/w1'],
    });
    expect(await a.run()).toMatchObject({ result: 'borrado' });
    expect(a.enviar).not.toHaveBeenCalled();
  });

  it('reintenta si el correo falla una vez', async () => {
    const mail = vi.fn().mockRejectedValueOnce(new Error('corte')).mockResolvedValue(undefined);
    const a = armar({ mail });
    expect(await a.run()).toMatchObject({ result: 'enviado' });
    expect(mail).toHaveBeenCalledTimes(2);
  });

  it('si el correo falla siempre, no lo marca como avisado y libera la reserva', async () => {
    const mail = vi.fn().mockRejectedValue(new Error('clave vencida'));
    const a = armar({ mail });
    expect(await a.run()).toMatchObject({ result: 'fallo_envio' });
    expect(mail).toHaveBeenCalledTimes(3);
    expect(a.w().notifiedEmailAt).toBeUndefined();
    expect(a.w().notifiedEmailClaimMs).toBeNull();
  });

  it('no escribe nombres de clientes ni correos en los registros', async () => {
    const a = armar();
    await a.run();
    expect(JSON.stringify(a.log.mock.calls)).not.toMatch(/Cliente Ficticio|@/);
  });
});

describe('rutaExcelValida', () => {
  it.each([
    ['waitlist-excels/vde1/w1.xlsx', true],
    ['waitlist-excels/w1.xlsx', true],
    ['waitlist-excels/otro/w1.xlsx', false],
    ['waitlist-excels/vde1/../../firestore/w1.xlsx', false],
    ['firestore/respaldo.xlsx', false],
    ['waitlist-excels/vde1/w2.xlsx', false],
    ['', false],
    [null, false],
  ])('%s → %s', (ruta, ok) => {
    expect(rutaExcelValida(ruta, 'vde1', 'w1')).toBe(ok);
  });
});

describe('buildWaitlistEmail', () => {
  it('escapa el HTML y saca saltos de línea del asunto', () => {
    const m = buildWaitlistEmail('ANA', {
      clientName: 'A <b>&\r\nBcc: x',
      clientLocality: '<i>L</i>',
    });
    expect(m.html).not.toMatch(/<b>&|<i>L/);
    expect(m.html).toContain('&lt;i&gt;L');
    expect(m.subject).not.toMatch(/[\r\n]/);
  });

  it('muestra la fecha en hora argentina', () => {
    const m = buildWaitlistEmail('ANA', {
      createdAt: { toDate: () => new Date('2026-01-02T02:30:00Z') },
    });
    expect(m.text).toContain('01/01/2026 23:30 (AR)');
    expect(m.text).toContain('sin nombre');
  });
});
