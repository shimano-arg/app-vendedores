// @ts-nocheck
// Panel de Control: quién ve la sección Pedidos recomendados. Guarda el
// interruptor general y la lista de vendedores que la prueban.

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );

export const htmlPanelRecomendados = () =>
  '<div class="pc-card" style="background:var(--bg-elevated);border:1.5px solid var(--border-subtle);border-radius:8px;padding:14px 16px;margin-top:10px;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap"><div style="flex:1;min-width:260px"><label for="pc-recomendados" style="font-size:13px;font-weight:700;color:var(--text-primary)">Pedidos recomendados</label><div style="font-size:11px;color:var(--text-muted);line-height:1.5">Quién ve la sección. El cálculo de las 5:00 corre igual aunque esté apagada.</div></div><select id="pc-recomendados" class="pdm-input" disabled><option>Cargando…</option></select></div>';

/** @param {any} flags @param {any} config */
export function opcionActual(flags, config) {
  if (flags?.pedidos_recomendados_enabled !== true) return 'apagada';
  const pilotos = Array.isArray(config?.pilotos) ? config.pilotos : [];
  return pilotos.length ? `solo:${pilotos.join(',')}` : 'direccion';
}

/** @param {{ db: any, vendedores: { key: string, label: string }[] }} x */
export async function activarPanelRecomendados({ db, vendedores }) {
  const sel = document.getElementById('pc-recomendados');
  if (!sel) return;
  const flagsRef = db.doc('app_config/feature_flags');
  const configRef = db.doc('app_config/recomendados_config');
  let actual;
  const pintar = () => {
    const opciones = [
      ['apagada', 'Apagada'],
      ['direccion', 'Solo admin y gerente'],
      ...vendedores.map((v) => [`solo:${v.key}`, `Prueba: ${v.label}`]),
      ['solo:*', 'Todos'],
    ];
    // Varios vendedores de prueba, cargados a mano: se muestran sin perderlos.
    if (!opciones.some(([v]) => v === actual))
      opciones.push([actual, `Prueba: ${actual.slice(5)}`]);
    sel.innerHTML = opciones
      .map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`)
      .join('');
    sel.value = actual;
    sel.disabled = false;
  };
  try {
    const [flags, config] = await Promise.all([flagsRef.get(), configRef.get()]);
    actual = opcionActual(flags.data(), config.data());
  } catch (e) {
    console.warn('[panel-control] recomendados: no se pudo leer', e?.code || e);
    sel.innerHTML = '<option>No se pudo leer el estado</option>';
    return;
  }
  pintar();
  sel.onchange = async () => {
    const nuevo = sel.value;
    sel.disabled = true;
    try {
      // Primero la lista: así nunca queda prendida para quien no corresponde.
      if (nuevo !== 'apagada') {
        const pilotos = nuevo === 'direccion' ? [] : nuevo.slice(5).split(',');
        await configRef.set({ pilotos }, { merge: true });
      }
      await flagsRef.set({ pedidos_recomendados_enabled: nuevo !== 'apagada' }, { merge: true });
      actual = nuevo;
    } catch (e) {
      console.error('[panel-control] recomendados: no se pudo guardar', e?.code || e);
      window._logClientWriteFailed?.('app_config/recomendados_config', e, {
        handler: 'pc-recomendados',
      });
      window.alert('No se pudo guardar el cambio. Volvé a intentar.');
    }
    pintar();
  };
}
