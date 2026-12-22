// @ts-nocheck
// Globals leídos del entorno (declarados en index.html inline):
// fbDb, firebase, currentUser, userRole, escapeHtml, escapeAttr, titleCase,
// showSyncTag, compressImage, XLSX, closeClientApplicationDetail,
// myRendicionesApproverUid, myRendicionesApproverEmail (top-level lets del
// inline, visibles al bundle via free reference gracias al Global Environment
// Record compartido).
// 2026-09-09 anti-duplicados (Fase 3): import de logica pura + chequeo
// pre-submit contra Firestore por ticketNormalizado.
import { safeDownloadHref, safeImgSrc } from '../pure/html-safe.js';
import {
  formatMensajeConCodigo,
  getServerErrorCode,
  isRoleRequiredError,
} from '../pure/mensajes-vendedor.js';
import {
  datosComprobante,
  esComprobantePdf,
  MAX_PDF_BYTES,
} from '../pure/rendicion-comprobante.js';
import { chequearMatchDuplicado, normalizarTicket } from '../pure/rendicion-duplicate.js';

// Módulo extraído verbatim: tipado real fuera de scope E2.e.
//
// RENDICIONES - solicitud anticipo + gastos con foto + aprobación
// (OCR de tickets vía Gemini API + upload a Firebase Storage).
// Extraído verbatim de index.html (líneas 12994-13894 pre-E2.e) como parte
// de E2.e (e2b-perf 2026-07-28). Preserva 100% comportamiento.
//
// Cross-scope state (via window):
// - window.unsubMisRendiciones + window.unsubTodasRendiciones: listeners con
// cleanup en detachFirebaseListeners() del inline (línea ~24758 pre-E2.e).
// Locals al módulo: geminiApiKeyCache, rdSolicitudAdj, rdGastoFoto,
// misRendiciones, todasRendiciones, todasRendFilter + 3 constantes
// (GEMINI_MODEL, GEMINI_OCR_PROMPT, SELF_APPROVE_RENDICIONES_EMAILS).
// ============================================================
// RENDICIONES - solicitud anticipo + gastos con foto + aprobacion
// ============================================================
// El responsable de rendiciones se define POR USUARIO desde el Panel Usuarios
// (campo rendicionesApproverUid en /roles/{uid}). Si no hay ninguno asignado,
// la rendicion no se puede enviar. Si el aprobador queda sin rol valido,
// fallback a admin.
//
// === OCR con Gemini API ===
// La API key se carga desde Firestore (collection app_config, doc 'gemini',
// campo 'apiKey'). Se cachea en memoria al primer uso. El admin la configura
// desde el Panel Usuarios -> seccion "Gemini API Key".
// v551 (2026-08-19) SECURITY: API key de Gemini movida de Firestore
// (app_config/gemini) a Secret Manager. Frontend nunca ve la key —
// invoca geminiOcrProxy (functions/index.js) que la usa server-side.
// GEMINI_MODEL + prompt viven en functions/core/gemini-ocr-core.js.
async function extractTicketDataWithGemini(dataUrl) {
  // dataUrl: 'data:image/jpeg;base64,...'
  const m = /^data:(image\/\w+);base64,(.+)$/.exec(dataUrl || '');
  if (!m) throw new Error('Formato de imagen invalido');
  const mimeType = m[1];
  const imageBase64 = m[2];

  // Region matchea el deploy del CF (southamerica-east1). Sin region
  // firebase.functions() default us-central1 y da 404. Ver
  // src/sap-client.js:47-56 para el analisis del pattern.
  const callable = firebase.app().functions('southamerica-east1').httpsCallable('geminiOcrProxy');

  // Timeout client-side de 60s como red final. El CF interno tiene su
  // propio timeoutMs=45s al fetch de Gemini + timeoutSeconds=60 al onCall.
  // Sin este race, si la red entre browser y CF muere durante el request
  // el spinner "Analizando ticket con IA..." queda pegado para siempre.
  const CALL_TIMEOUT_MS = 60000;
  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(
      () => reject(new Error('Timeout de 60s esperando respuesta del OCR. Completa manual.')),
      CALL_TIMEOUT_MS
    );
  });

  let res;
  try {
    res = await Promise.race([callable({ imageBase64, mimeType }), timeoutPromise]);
  } catch (e) {
    const code = e && e.code ? String(e.code) : '';
    const msg = e && e.message ? String(e.message) : String(e);
    if (code === 'functions/deadline-exceeded' || /Timeout de 60s/.test(msg)) {
      throw new Error(
        'Gemini tardo demasiado. Completa el formulario manualmente y envia el gasto.'
      );
    }
    if (isRoleRequiredError(e)) {
      // Gate de rol server-side: el usuario no tiene rol aprobado. No es App
      // Check; reintentar o borrar datos del sitio no lo resuelve.
      throw new Error(formatMensajeConCodigo('ROLE_REQUIRED'));
    }
    if (getServerErrorCode(e) === 'ROLE_CHECK_UNAVAILABLE') {
      // Falla transitoria al verificar el permiso: tampoco es App Check.
      throw new Error(formatMensajeConCodigo('ROLE_CHECK_UNAVAILABLE'));
    }
    if (code === 'functions/unauthenticated' || code === 'functions/permission-denied') {
      // v985 (2026-09-17): Fix reporte VDE. Antes solo mostrabamos el error
      // sin intentar recovery. Ahora hacemos 2 cosas:
      //   1. force-refresh del AppCheck token (resuelve tokens stale)
      //   2. retry del callable con el token fresco
      // Si el retry funciona, el user no se entera del error.
      // Si tambien falla, mensaje mejorado tratando AppCheck throttle como
      // causa principal (es la mas comun; reCAPTCHA v3 se auto-throttlea 24h
      // por-browser cuando detecta comportamiento "raro" o recibe repetidos
      // 403). Fix definitivo desde el user: Clear Site Data.
      console.warn('[OCR rendicion] callable fallo, intentando refresh AppCheck + retry', {
        code,
        msg,
      });
      let retryOk = false;
      /** @type {string|null} */
      let retryRoleMsg = null;
      try {
        if (typeof firebase !== 'undefined' && firebase.appCheck) {
          // force refresh — devuelve un token nuevo o lanza si throttle real
          await firebase.appCheck().getToken(true);
          res = await Promise.race([callable({ imageBase64, mimeType }), timeoutPromise]);
          retryOk = true;
          console.log('[OCR rendicion] retry con refresh exitoso');
        }
      } catch (retryErr) {
        console.warn('[OCR rendicion] retry con refresh tambien fallo', {
          retryCode: retryErr && retryErr.code,
          retryMsg: retryErr && retryErr.message,
        });
        // Si el reintento ya pasó App Check y lo rechazó el gate de rol, el
        // problema es de permiso, no de App Check: mostrar ese mensaje.
        if (isRoleRequiredError(retryErr)) {
          retryRoleMsg = formatMensajeConCodigo('ROLE_REQUIRED');
        } else if (getServerErrorCode(retryErr) === 'ROLE_CHECK_UNAVAILABLE') {
          retryRoleMsg = formatMensajeConCodigo('ROLE_CHECK_UNAVAILABLE');
        }
      }
      if (retryRoleMsg) throw new Error(retryRoleMsg);
      if (!retryOk) {
        const instrucciones =
          'Hace esto en tu telefono:\n' +
          '1) Abri el menu del navegador (los 3 puntitos)\n' +
          '2) Buscá "Configuracion" o "Ajustes del sitio"\n' +
          '3) Busca "shimano-arg.github.io" y toca "Borrar datos" o "Restablecer permisos"\n' +
          '4) Cerra el navegador y volvé a abrir la app\n' +
          '5) Volve a loguearte con Google\n\n' +
          'Si sigue fallando, avisale a Mariano.';
        throw new Error(
          'La verificacion de seguridad (App Check) esta bloqueada — reCAPTCHA v3 se auto-throttlea 24h.\n\n' +
            instrucciones
        );
      }
      // retryOk===true → seguimos con el flow normal, `res` tiene el resultado
    } else if (code === 'functions/failed-precondition') {
      throw new Error('El OCR no esta configurado en el servidor. Avisale a Mariano.');
    } else {
      // v961: log detallado para diagnostico. Mantener el mensaje al user simple.
      console.warn('[OCR rendicion] callable failed', { code, msg, err: e });
      // GEMINI_OCR_FAILED con code 'internal': el servidor manda un texto
      // genérico; se muestra el mensaje §68. Con otro code (imagen grande,
      // tipo no soportado) el servidor manda un texto fijo y útil: se conserva.
      if (getServerErrorCode(e) === 'GEMINI_OCR_FAILED' && code === 'functions/internal') {
        throw new Error(formatMensajeConCodigo('GEMINI_OCR_FAILED'));
      }
      throw new Error('OCR fallo: ' + msg);
    }
  }
  const parsed = res && res.data;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('OCR devolvio respuesta invalida');
  }
  return parsed;
}

function fillRendGastoFormFromOcr(d) {
  // Mapea el JSON de Gemini a los campos del form. Acepta nulls.
  // v992 (SecAudit run-1 CRITICAL #2): cuando el OCR devuelve un enum que
  // NO matchea las opciones del dropdown (silenced pre-v992), acumular el
  // campo en unmatched[] y mostrar al final un warning visible al VDE.
  // Antes era silent skip -> el VDE no se enteraba y podia terminar
  // enviando un gasto con moneda/tipoGasto en blanco.
  const unmatched = [];
  function setV(id, v) {
    const el = document.getElementById(id);
    if (!el) return;
    if (v == null) return;
    el.value = typeof v === 'number' ? v : String(v);
  }
  function setValid(id, v, _validOptions) {
    const el = document.getElementById(id);
    if (!el) return;
    if (v == null) return;
    const s = String(v).toUpperCase();
    // Buscar opcion que matchee
    const opts = [...el.options].map((o) => o.value);
    const hit = opts.find((o) => o.toUpperCase() === s);
    if (hit) {
      el.value = hit;
    } else {
      unmatched.push({ campo: id.replace(/^rg-/, ''), valor: s.slice(0, 40) });
    }
  }
  setV('rg-numero', d.numeroTicket);
  setValid('rg-desc', d.descripcion); // dropdown ahora
  setValid('rg-modoPago', d.modoPago);
  setValid('rg-moneda', d.moneda);
  setValid('rg-tipoGasto', d.tipoGasto);
  if (d.importe != null) setV('rg-importe', d.importe);
  if (d.importeUsd != null) setV('rg-importeUsd', d.importeUsd);
  setValid('rg-divGasto', d.divisionGasto || 'GASTO LOCAL');
  setV('rg-obs', d.observaciones);
  if (unmatched.length) {
    console.warn('[OCR rendicion] campos con valor invalido', unmatched);
    try {
      alert(
        'El OCR extrajo el ticket, pero no reconoció algunos campos.\n\n' +
          'Completalos a mano antes de enviar:\n\n' +
          unmatched
            .map((u) => '- ' + u.campo + (u.valor ? ' (leyo: ' + u.valor + ')' : ''))
            .join('\n') +
          '\n\nSi ves esto seguido, avisale a Mariano.'
      );
    } catch (_e) {
      /* fallback silent */
    }
  }
}

let rdSolicitudAdj = null; // base64 del adjunto Excel/PDF/imagen
let rdGastoFoto = null; // base64 del ticket (foto o, desde 2026-12-22, PDF)
let rdGastoFotoNombre = ''; // nombre del PDF, para mostrarlo
let misRendiciones = [];
if (typeof window.unsubMisRendiciones === 'undefined') window.unsubMisRendiciones = null;

function ensureRendicionesListener() {
  if (unsubMisRendiciones || !currentUser || !fbDb) return;
  window.unsubMisRendiciones = fbDb
    .collection('rendiciones')
    .where('ownerUid', '==', currentUser.uid)
    .onSnapshot(
      (qs) => {
        misRendiciones = [];
        qs.forEach((d) => misRendiciones.push(Object.assign({ _fsId: d.id }, d.data())));
        misRendiciones.sort((a, b) => {
          // v563 (2026-08-20): docs recien agregados con `serverTimestamp()`
          // pendiente aparecen en el snapshot local con `createdAt=null` antes
          // de que el server confirme. Fallback Infinity los ordena arriba
          // (son los mas nuevos). Antes: fallback 0 los mandaba al final →
          // Federico reporto que tenia que refrescar para ver la rendicion
          // recien enviada.
          const ta = a.createdAt && a.createdAt.toMillis ? a.createdAt.toMillis() : Infinity;
          const tb = b.createdAt && b.createdAt.toMillis ? b.createdAt.toMillis() : Infinity;
          return tb - ta;
        });
        const pane = document.getElementById('rd-pane-mias');
        if (pane && pane.style.display !== 'none') renderMisRendiciones();
        const c = document.getElementById('rd-sub-count-mias');
        if (c) {
          const pendientes = misRendiciones.filter((r) => r.status === 'pending_approval').length;
          c.textContent = pendientes > 0 ? pendientes : '';
        }
      },
      (err) => console.warn('rendiciones listener', err)
    );
}

window.setRendSubtab = function (sub) {
  document
    .querySelectorAll('.rd-subtab-btn')
    .forEach((b) => b.classList.toggle('active', b.dataset.rdsub === sub));
  document.getElementById('rd-pane-solicitud').style.display = sub === 'solicitud' ? '' : 'none';
  document.getElementById('rd-pane-gasto').style.display = sub === 'gasto' ? '' : 'none';
  document.getElementById('rd-pane-mias').style.display = sub === 'mias' ? '' : 'none';
  // v289+: sub-tab TODAS solo visible para admin/gerente.
  const paneTodas = document.getElementById('rd-pane-todas');
  if (paneTodas) paneTodas.style.display = sub === 'todas' ? '' : 'none';
  if (sub === 'mias') renderMisRendiciones();
  if (sub === 'todas') {
    ensureTodasRendicionesListener();
    renderTodasRendiciones();
  }
};

// Adjunto del form de solicitud (Excel/PDF/imagen)
window.onRendAttach = async function (input) {
  const f = input.files && input.files[0];
  if (!f) return;
  try {
    // Si es imagen, comprimir. Si es excel/pdf, guardar tal cual (base64 sin compresion)
    if (f.type && f.type.startsWith('image/')) {
      // v562: 1400/0.78 -> 1000/0.7, mismo motivo que onRendFotoTicket.
      rdSolicitudAdj = { name: f.name, type: f.type, data: await compressImage(f, 1000, 0.7) };
    } else {
      const reader = new FileReader();
      rdSolicitudAdj = await new Promise((resolve, reject) => {
        reader.onload = (e) => resolve({ name: f.name, type: f.type, data: e.target.result });
        reader.onerror = reject;
        reader.readAsDataURL(f);
      });
    }
  } catch (e) {
    console.warn('rend attach', e);
    alert(
      'No se pudo procesar el adjunto (posible falta de memoria si es una ' +
        'foto grande). Probá con un archivo mas chico.'
    );
    input.value = '';
    return;
  }
  input.value = '';
  refreshRendAdjGrid();
};
window.removeRendAttach = function () {
  rdSolicitudAdj = null;
  refreshRendAdjGrid();
};
function refreshRendAdjGrid() {
  const grid = document.getElementById('rd-adj-grid');
  if (!grid) return;
  if (rdSolicitudAdj) {
    const isImg = rdSolicitudAdj.type && rdSolicitudAdj.type.startsWith('image/');
    const preview = isImg
      ? '<img src="' + safeImgSrc(rdSolicitudAdj.data) + '"/>'
      : '<div style="font-size:9px;text-align:center;padding:14px 4px;color:var(--text-secondary);word-break:break-all"><br>' +
        escapeHtml(rdSolicitudAdj.name) +
        '</div>';
    grid.innerHTML =
      '<div class="photo-cell">' +
      preview +
      '<button type="button" class="rm" onclick="removeRendAttach()">&times;</button></div>';
  } else {
    grid.innerHTML =
      '<label class="photo-cell add"><input type="file" accept=".xlsx,.xls,.csv,image/*,.pdf" onchange="onRendAttach(this)"/>+</label>';
  }
}

window.onRendFotoTicket = async function (input) {
  const f = input.files && input.files[0];
  if (!f) return;
  // 2026-12-22: factura en PDF. Va tal cual (sin compresión) y sin lectura
  // con IA, que solo lee fotos: los campos se completan a mano.
  const esPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
  if (esPdf) {
    input.value = '';
    if (f.size > MAX_PDF_BYTES) {
      alert('El PDF pesa más de 8 MB. Probá con uno más chico o sacale una foto.');
      return;
    }
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(String(e.target?.result || ''));
        reader.onerror = reject;
        reader.readAsDataURL(f);
      });
      // Algunos celulares mandan el PDF sin tipo: se lo ponemos.
      rdGastoFoto = String(dataUrl).replace(/^data:[^;]*;base64,/, 'data:application/pdf;base64,');
      rdGastoFotoNombre = f.name || 'factura.pdf';
    } catch (e) {
      console.warn('pdf ticket', e);
      alert('No se pudo leer el PDF. Probá de nuevo o sacale una foto.');
      return;
    }
    refreshRendFotoGrid();
    const statusEl = document.getElementById('rd-ocr-status');
    if (statusEl) {
      statusEl.textContent =
        'PDF cargado. Completá los campos a mano: la lectura automática solo funciona con fotos.';
      statusEl.style.cssText = 'margin-top:8px;font-size:11px;color:var(--text-secondary)';
    }
    return;
  }
  rdGastoFotoNombre = '';
  // v562 (2026-08-20): baja compresion 1400/0.78 -> 1000/0.7 (~200 KB) para
  // evitar OOM en dispositivos modestos (Federico reporto tab crash + "espacio
  // insuficiente" del sistema al enviar rendicion — kill del proceso web
  // durante decode del bitmap 12MP). OCR sigue funcionando bien con 1000px.
  // Try/catch con mensaje explicito al usuario en vez de warn silencioso.
  try {
    rdGastoFoto = await compressImage(f, 1000, 0.7);
  } catch (e) {
    console.warn('foto ticket', e);
    alert(
      'No se pudo procesar la foto (posible falta de memoria). Probá sacarla ' +
        'de nuevo con la app "Camara" (no HDR/RAW) y volvé a intentarlo, o ' +
        'usá una foto mas chica.'
    );
    input.value = '';
    return;
  }
  input.value = '';
  refreshRendFotoGrid();
  // Auto-extraer datos con Gemini OCR
  if (rdGastoFoto) {
    runRendGastoOcr(false);
  }
};

window.reRunRendGastoOcr = function () {
  runRendGastoOcr(true);
};

async function runRendGastoOcr(isManualRetry) {
  if (!rdGastoFoto) {
    alert('Primero subi una foto del ticket.');
    return;
  }
  if (datosComprobante(rdGastoFoto)?.tipo === 'pdf') {
    alert('La lectura automática solo funciona con fotos. Con PDF completá los campos a mano.');
    return;
  }
  const statusEl = document.getElementById('rd-ocr-status');
  if (statusEl) {
    statusEl.innerHTML =
      '<div style="background:#dbeafe;border:1px solid #93c5fd;border-radius:5px;padding:8px 10px;font-size:11px;color:#1e40af;display:flex;align-items:center;gap:8px"><span class="ocr-spinner"></span>Analizando ticket con IA...</div>';
    statusEl.style.display = '';
  }
  try {
    const data = await extractTicketDataWithGemini(rdGastoFoto);
    fillRendGastoFormFromOcr(data);
    if (statusEl) {
      statusEl.innerHTML =
        '<div style="background:var(--color-warning-bg);border:1px solid #fcd34d;border-radius:5px;padding:8px 10px;font-size:11px;color:#78350f">' +
        '<b>Revisa los campos</b> autocompletados antes de enviar. La IA puede equivocarse, sobre todo en montos, numero de ticket y descripcion. ' +
        '<button type="button" onclick="reRunRendGastoOcr()" style="background:#0891b2;color:#fff;border:none;border-radius:3px;padding:3px 8px;font-size:10px;font-weight:800;cursor:pointer;margin-left:6px">Re-analizar</button>' +
        '</div>';
    }
    showSyncTag('Campos autocompletados');
  } catch (e) {
    console.error('OCR error', e);
    if (statusEl) {
      // v961 (2026-09-17): render seguro sin innerHTML. Antes se cortaba
      // el detalle a 120 chars y se perdian las instrucciones multi-linea
      // (bug AppCheck throttle 24h de reCAPTCHA — ver
      // memory/reference_appcheck_throttle_24h.md). Ahora si el mensaje trae
      // instrucciones detalladas (>120 chars o multi-linea), se muestran
      // completas con <pre> preservando saltos.
      const rawMsg = String(e.message || e);
      const isLongDetailed = rawMsg.length > 120 || rawMsg.includes('\n');
      // Limpiar statusEl y construir children seguro con DOM APIs.
      while (statusEl.firstChild) statusEl.removeChild(statusEl.firstChild);
      const box = document.createElement('div');
      box.style.cssText =
        'background:var(--color-danger-bg);border:1px solid #fca5a5;border-radius:5px;padding:10px 12px;font-size:11px;color:var(--color-danger-strong)';
      if (isLongDetailed) {
        const parts = rawMsg.split('\n\n');
        const titulo = parts[0] || '';
        const detalle = parts.slice(1).join('\n\n');
        const b = document.createElement('b');
        b.textContent = titulo;
        box.appendChild(b);
        if (detalle) {
          const pre = document.createElement('pre');
          pre.style.cssText =
            'margin:8px 0 6px;font-family:inherit;font-size:11px;white-space:pre-wrap;color:var(--text-primary);line-height:1.5';
          pre.textContent = detalle;
          box.appendChild(pre);
        }
        const btnWrap = document.createElement('div');
        btnWrap.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-top:6px';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = 'Reintentar';
        btn.style.cssText =
          'background:#0891b2;color:#fff;border:none;border-radius:3px;padding:4px 10px;font-size:10px;font-weight:800;cursor:pointer';
        btn.onclick = () => {
          if (typeof window.reRunRendGastoOcr === 'function') window.reRunRendGastoOcr();
        };
        btnWrap.appendChild(btn);
        const hint = document.createElement('span');
        hint.style.cssText = 'font-size:10px;color:var(--text-muted);align-self:center';
        hint.textContent = 'o carga los campos a mano abajo';
        btnWrap.appendChild(hint);
        box.appendChild(btnWrap);
      } else {
        const b = document.createElement('b');
        b.textContent = 'No se pudieron extraer los datos.';
        box.appendChild(b);
        box.appendChild(document.createTextNode(' Compleí el form manualmente.'));
        box.appendChild(document.createElement('br'));
        const span = document.createElement('span');
        span.style.cssText = 'font-size:10px;opacity:.8';
        span.textContent = 'Detalle: ' + rawMsg.slice(0, 120);
        box.appendChild(span);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = 'Reintentar';
        btn.style.cssText =
          'background:#0891b2;color:#fff;border:none;border-radius:3px;padding:3px 8px;font-size:10px;font-weight:800;cursor:pointer;margin-left:6px';
        btn.onclick = () => {
          if (typeof window.reRunRendGastoOcr === 'function') window.reRunRendGastoOcr();
        };
        box.appendChild(btn);
      }
      statusEl.appendChild(box);
    }
    if (isManualRetry) alert('OCR fallo: ' + (e.message || e));
  }
}
window.removeRendFotoTicket = function () {
  rdGastoFoto = null;
  rdGastoFotoNombre = '';
  refreshRendFotoGrid();
  const statusEl = document.getElementById('rd-ocr-status');
  if (statusEl) {
    statusEl.innerHTML = '';
    statusEl.style.display = 'none';
  }
};
function refreshRendFotoGrid() {
  const grid = document.getElementById('rd-foto-grid');
  if (!grid) return;
  if (rdGastoFoto && datosComprobante(rdGastoFoto)?.tipo === 'pdf') {
    grid.innerHTML =
      '<div class="photo-cell"><div style="font-size:9px;text-align:center;padding:10px 4px;color:var(--text-secondary);word-break:break-all"><b style="display:block;font-size:13px;color:#b91c1c">PDF</b>' +
      escapeHtml(rdGastoFotoNombre || 'factura.pdf') +
      '</div><button type="button" class="rm" onclick="removeRendFotoTicket()">&times;</button></div>';
  } else if (rdGastoFoto) {
    grid.innerHTML =
      '<div class="photo-cell"><img src="' +
      safeImgSrc(rdGastoFoto) +
      '"/><button type="button" class="rm" onclick="removeRendFotoTicket()">&times;</button></div>';
  } else {
    grid.innerHTML =
      '<label class="photo-cell add" style="background:#fce7f3;border-color:#f9a8d4;color:#9d174d;font-size:10px;font-weight:800;letter-spacing:.3px"><input type="file" accept="image/*" capture="environment" style="display:none" onchange="onRendFotoTicket(this)"/>SACAR<br>FOTO</label>' +
      '<label class="photo-cell add" style="background:#dbeafe;border-color:#93c5fd;color:#1e40af;font-size:10px;font-weight:800;letter-spacing:.3px"><input type="file" accept="image/*,application/pdf,.pdf" style="display:none" onchange="onRendFotoTicket(this)"/>ELEGIR FOTO<br>O PDF</label>';
  }
}

// v308+: usuarios que auto-aprueban sus rendiciones (directores del area).
// No requieren un responsable externo asignado en Panel Usuarios; el
// submit del gasto/solicitud queda con status='approved' + approvedBy = self.
// Motivo: Diego Valsi es director del area y rinde directo, sin necesidad
// de que otro apruebe. Agregar mas emails aqui si suma otro director.
const SELF_APPROVE_RENDICIONES_EMAILS = new Set(['diego.valsi@shimano.uy']);

function isSelfApproverForRendiciones() {
  const email = ((currentUser && currentUser.email) || '').toLowerCase().trim();
  return SELF_APPROVE_RENDICIONES_EMAILS.has(email);
}

async function resolveMyRendicionesApprover() {
  // Devuelve {uid, email} del responsable asignado al usuario logueado.
  // Si no esta asignado o el doc no existe, devuelve null.
  //
  // IMPORTANTE: los vendedores NO pueden leer /roles/{otroUid} por security
  // rules. Estrategia:
  // 1. Si tenemos el email cacheado en /roles/{yo}.rendicionesApproverEmail
  // (lo escribe bulkAssignApprover), usar eso directo - 0 reads extra.
  // 2. Si no, leer del directorio publico app_config/users_directory que
  // admin sincroniza al abrir Panel Usuarios.
  // 3. Fallback /roles (solo funciona para admin/gerente).
  if (!myRendicionesApproverUid) return null;
  if (myRendicionesApproverEmail) {
    return {
      uid: myRendicionesApproverUid,
      email: myRendicionesApproverEmail,
      name: myRendicionesApproverEmail,
    };
  }
  try {
    const dirSnap = await fbDb.collection('app_config').doc('users_directory').get();
    if (dirSnap.exists) {
      const dir = (dirSnap.data() || {}).users || {};
      const u = dir[myRendicionesApproverUid];
      if (u) {
        return {
          uid: myRendicionesApproverUid,
          email: u.email || '',
          name: u.displayName || u.email || '',
        };
      }
    }
  } catch (e) {
    console.warn('resolve approver via directory', e);
  }
  // S-7 P0-A Fase 2B (2026-11-25): callable getUsersDirectoryCF con filtro
  // uids=[approverUid] en vez de /roles/{uid} directo. Post-#1445, VDE
  // (rinde) solo puede leer su propio roles doc + el del VDI partner; para
  // casos borde (admin aprobando VDE sin cache ni directorio publico) el
  // callable valida permission server-side y strippa secretos.
  // Fail-closed: si la callable falla, devolvemos null → caller registra
  // sin aprobador y admin lo reasigna manualmente.
  try {
    const callable = firebase
      .app()
      .functions('southamerica-east1')
      .httpsCallable('getUsersDirectoryCF');
    const result = await callable({ uids: [myRendicionesApproverUid] });
    const users =
      result && result.data && Array.isArray(result.data.users) ? result.data.users : [];
    const u = users.find((x) => x && x.uid === myRendicionesApproverUid);
    if (!u) return null;
    return {
      uid: myRendicionesApproverUid,
      email: u.email || '',
      name: u.displayName || u.email || '',
    };
  } catch (e) {
    console.warn('[getUsersDirectoryCF] resolve approver fallo', e);
    return null;
  }
}

async function notifyRendicionApprover(approver, title, description, rendId) {
  if (!approver || !approver.uid) return;
  try {
    await fbDb.collection('notifications').add({
      type: 'rendicion_approval',
      fromUid: currentUser.uid,
      fromEmail: currentUser.email || '',
      fromName: currentUser.displayName || currentUser.email || '',
      targetUid: approver.uid,
      targetEmail: approver.email,
      title: title,
      description: description,
      rendicionId: rendId,
      status: 'unread',
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    });
  } catch (e) {
    console.warn('notif approver', approver.email, e);
  }
}

window.submitRendSolicitud = async function () {
  function read(id) {
    const el = document.getElementById(id);
    return el ? (el.value || '').trim() : '';
  }
  const errors = [];
  [
    'rd-solicitadoPor',
    'rd-motivo',
    'rd-tipoOp',
    'rd-importe',
    'rd-moneda',
    'rd-obs',
    'rd-estado',
  ].forEach((id) => {
    if (!read(id)) errors.push(id.replace('rd-', ''));
  });
  if (errors.length) {
    alert('Faltan: ' + errors.join(', '));
    return;
  }
  // v758 (2026-08-31): importe debe ser > 0. El type=number required de HTML5
  // acepta "0" como valor valido y parseFloat lo convierte a 0. Cuando el flow
  // Power Automate "Cargar rendiciones aprobadas a SharePoint" recibe importe=0
  // en el paso Create item 1 falla con OpenApiOperationParameterTypeConversion
  // (SharePoint column es Number/double, no acepta "" que es como se serializa
  // 0 en algunos formatos de Excel table). Ademas, una solicitud con importe=0
  // no tiene sentido de negocio - siempre hay un monto a solicitar/rendir.
  const importeNum = parseFloat(read('rd-importe'));
  if (!Number.isFinite(importeNum) || importeNum <= 0) {
    alert('El importe tiene que ser mayor a 0. Cargalo antes de enviar.');
    const el = document.getElementById('rd-importe');
    if (el) el.focus();
    return;
  }
  // v308+: Diego (director) auto-aprueba. Mismo patron que submitRendGasto.
  const selfApprove = isSelfApproverForRendiciones();
  let approver;
  if (selfApprove) {
    approver = {
      uid: currentUser.uid,
      email: currentUser.email || '',
      name: (currentUser.displayName || currentUser.email || '') + ' (auto, director)',
    };
    if (!confirm('Registrar esta solicitud (auto-aprobada como director del area)?')) return;
  } else {
    approver = await resolveMyRendicionesApprover();
    if (!approver) {
      alert(
        'No tenes un responsable de rendiciones asignado. Pedile a Mariano que lo configure en el Panel Usuarios.'
      );
      return;
    }
    if (
      !confirm(
        'Enviar la solicitud a "' +
          (approver.name || approver.email) +
          '"? Va a quedar PENDIENTE DE APROBACION hasta que la apruebe.'
      )
    )
      return;
  }
  const data = {
    tipo: 'solicitud',
    solicitadoPor: read('rd-solicitadoPor'),
    motivo: read('rd-motivo'),
    tipoOperacion: read('rd-tipoOp'),
    importe: importeNum,
    moneda: read('rd-moneda'),
    observaciones: read('rd-obs'),
    estadoSolicitud: read('rd-estado'),
    adjunto: rdSolicitudAdj || null,
    ownerUid: currentUser.uid,
    ownerEmail: currentUser.email || '',
    ownerName: currentUser.displayName || currentUser.email || '',
    vendor: assignedVendor || null,
    approverUid: approver.uid,
    approverEmail: approver.email,
    status: selfApprove ? 'approved' : 'pending_approval',
    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
  };
  if (selfApprove) {
    data.approvedAt = firebase.firestore.FieldValue.serverTimestamp();
    data.approvedBy = currentUser.uid;
    data.approvedByEmail = currentUser.email || '';
    data.approvalNote = 'Auto-aprobada (director del area)';
  }
  const btn = document.querySelector('#rd-solicitud-form .btn-confirm');
  if (btn) {
    btn.disabled = true;
    btn.textContent = selfApprove ? 'Registrando...' : 'Enviando...';
  }
  try {
    const ref = await fbDb.collection('rendiciones').add(data);
    if (!selfApprove) {
      await notifyRendicionApprover(
        approver,
        'Nueva solicitud: ' + data.tipoOperacion,
        'Vendedor: ' +
          (data.ownerName || data.ownerEmail) +
          '\nImporte: ' +
          data.importe +
          ' ' +
          data.moneda +
          '\nMotivo: ' +
          data.motivo,
        ref.id
      );
    }
    showSyncTag(
      selfApprove
        ? 'Solicitud registrada (auto-aprobada)'
        : 'Solicitud enviada a ' + (approver.name || approver.email)
    );
    document.getElementById('rd-solicitud-form').reset();
    rdSolicitudAdj = null;
    refreshRendAdjGrid();
    setRendSubtab('mias');
  } catch (e) {
    console.error('submit solicitud', e);
    alert('Error: ' + (e.message || e));
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Enviar solicitud';
    }
  }
};

// v308+: helper que sube una foto en formato data URL base64 a Firebase Storage
// bajo el path rendiciones/{ownerUid}/{timestamp}_ticket.{ext} y devuelve la
// downloadURL. Sirve tanto para el submit en vivo como para el script de
// retro-migracion de las 46 rendiciones que ya tienen fotoTicket embebido.
//
// v1008 (2026-09-22): reporte VDE — la app "lee la foto barbaro" pero al
// confirmar tira "unauthorized" en ingles. Fix defensivo triple:
//   1) Comprimir >5 MB con canvas (regla storage.rules exige <10 MB).
//   2) Force refresh IDToken pre-put (mata caso sesion vencida).
//   3) Mapear codes de Firebase Storage a mensaje en espanol.

const RENDICION_MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

async function _compressImageBlobIfNeeded(blob) {
  if (blob.size <= RENDICION_MAX_UPLOAD_BYTES) return blob;
  const bmp = await createImageBitmap(blob).catch(() => null);
  if (!bmp) return blob;
  const maxDim = 2000;
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  let quality = 0.82;
  let last = null;
  for (let i = 0; i < 4; i++) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, 0, 0, w, h);
    const out = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', quality)
    );
    last = out || last;
    if (out && out.size <= RENDICION_MAX_UPLOAD_BYTES) return out;
    quality -= 0.15;
    if (quality < 0.35) break;
  }
  return last || blob;
}

function _storageErrorMessageEs(err) {
  const code = (err && err.code) || '';
  if (code === 'storage/unauthorized') {
    return 'Firebase rechazo la subida. Cerra sesion y volve a entrar; si sigue avisale a Mariano.';
  }
  if (code === 'storage/quota-exceeded') {
    return 'Cuota de almacenamiento excedida. Avisale a Mariano.';
  }
  if (code === 'storage/unauthenticated') {
    return 'Sesion vencida. Cerra sesion y volve a entrar.';
  }
  if (code === 'storage/retry-limit-exceeded' || code === 'storage/canceled') {
    return 'La subida se corto. Verifica tu conexion y reintenta.';
  }
  return err && err.message ? err.message : 'Error desconocido subiendo la foto.';
}

async function uploadRendicionFotoToStorage(dataUrl, ownerUid) {
  if (!dataUrl || typeof dataUrl !== 'string') return '';
  // 2026-12-22: foto o factura PDF.
  const comp = datosComprobante(dataUrl);
  if (!comp) throw new Error('Formato invalido (esperado foto o PDF)');
  let ext = comp.ext;
  const b64 = comp.base64;
  // Convertir base64 a Blob (mas eficiente que putString para archivos grandes)
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  let blob = new Blob([bytes], { type: comp.mimeType });
  // v1008 defensa #1: comprimir si supera 5 MB (rule limite 10 MB con margen).
  // El PDF no se comprime: ya se limitó a 8 MB al elegirlo.
  if (comp.tipo === 'imagen' && blob.size > RENDICION_MAX_UPLOAD_BYTES) {
    const compressed = await _compressImageBlobIfNeeded(blob);
    if (compressed && compressed !== blob) {
      blob = compressed;
      ext = 'jpg';
    }
  }
  // v1008 defensa #2: force refresh IDToken pre-put (cubre session-expired).
  try {
    const fbAny = /** @type {any} */ (firebase);
    const auth = fbAny.auth && fbAny.auth();
    if (auth && auth.currentUser && typeof auth.currentUser.getIdToken === 'function') {
      await auth.currentUser.getIdToken(true);
    }
  } catch (_authErr) {
    console.warn('[rendiciones] getIdToken(true) fallo pre-upload:', _authErr);
  }
  const ts = Date.now();
  const path = 'rendiciones/' + (ownerUid || 'anonimo') + '/' + ts + '_ticket.' + ext;
  const ref = firebase.storage().ref(path);
  // v539 (2026-08-18): timeout 60s al upload Storage. Firebase Storage put no
  // soporta AbortController directo pero Promise.race con setTimeout resuelve
  // el bloqueo. Sin timeout el boton "Subiendo foto..." quedaba pegado
  // infinito si Storage colgaba (red rota / rules deny / foto muy grande).
  const putPromise = ref.put(blob, { contentType: blob.type || comp.mimeType });
  const timeoutPromise = new Promise((_resolve, reject) => {
    setTimeout(() => {
      try {
        putPromise.cancel?.();
      } catch (_e) {}
      reject(
        new Error(
          'Timeout: la subida de la foto tardo mas de 60 segundos. Verifica tu conexion y reintenta.'
        )
      );
    }, 60000);
  });
  try {
    const snap = await Promise.race([putPromise, timeoutPromise]);
    return await snap.ref.getDownloadURL();
  } catch (err) {
    // v1008 defensa #3: mensaje en espanol con hint segun code de Firebase.
    const legible = _storageErrorMessageEs(err);
    const wrapped = new Error(legible);
    wrapped.cause = err;
    wrapped.code = err && err.code;
    throw wrapped;
  }
}

/**
 * v857+ (2026-09-09) — anti-duplicados: pre-check cliente al submit.
 * Consulta Firestore por rendiciones del mismo owner en los ultimos 90 dias
 * con el mismo ticketNormalizado. Si hay match FUERTE contra approved/pending,
 * retorna la rendicion existente y el motivo. Si hay match DEBIL, tambien
 * lo retorna. Sin match, retorna null.
 *
 * Es una LINEA DE DEFENSA REDUNDANTE: el CF trigger onCreate hace la misma
 * validacion server-side. Este chequeo cliente ahorra 1 write innecesaria
 * cuando el vendedor va a submitear un obvio duplicado.
 *
 * @param {Object} rendicionData data que se va a submitear (SIN docId aun).
 * @returns {Promise<null | {existing: {id: string, data: any}, match: {strength: 'strong'|'weak', reason: string}}>}
 */
async function _antidupPreCheck(rendicionData) {
  try {
    if (!fbDb || !rendicionData || !rendicionData.ownerUid) return null;
    const ticketNorm = normalizarTicket(rendicionData.numeroTicket);
    if (!ticketNorm) {
      // Sin ticket no hay clave FUERTE — no consultamos (el CF cubre debiles).
      return null;
    }
    // Query indexado por (ownerUid, ticketNormalizado). En Firestore devuelve
    // rapido incluso con miles de rendiciones porque el indice compuesto
    // (ownerUid, ticketNormalizado, createdAt DESC) filtra exacto.
    const _since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const snap = await fbDb
      .collection('rendiciones')
      .where('ownerUid', '==', rendicionData.ownerUid)
      .where('ticketNormalizado', '==', ticketNorm)
      .get();
    for (const doc of snap.docs) {
      const otherData = doc.data() || {};
      // Ignorar rejected/duplicado_detectado — ya descartados.
      if (otherData.status === 'rejected') continue;
      if (otherData.status === 'duplicado_detectado') continue;
      const match = chequearMatchDuplicado(rendicionData, otherData);
      if (match) {
        return { existing: { id: doc.id, data: otherData }, match };
      }
    }
    return null;
  } catch (e) {
    console.warn('[antidup] pre-check fallo (no bloqueante):', e);
    return null; // en duda, no bloquear — el CF server-side es el gate real.
  }
}

/**
 * v857+ (2026-09-09) — formatea la card de "otra rendicion" para el alert
 * cuando hay match. Incluye link a la foto si existe.
 */
function _fmtRendicionDuplicada(existing) {
  const d = existing.data || {};
  const fecha =
    d.createdAt && d.createdAt.toDate
      ? d.createdAt.toDate().toLocaleString('es-AR')
      : d.createdAt || '(sin fecha)';
  const estado = d.status || '(sin estado)';
  const monto = d.importe != null ? `$${d.importe}` : '(sin monto)';
  const ticket = d.numeroTicket || '(sin ticket)';
  const foto = d.fotoTicketUrl ? `\nFoto: ${d.fotoTicketUrl}` : '';
  return `Ticket: ${ticket}\nImporte: ${monto}\nEstado: ${estado}\nCargada: ${fecha}${foto}`;
}

window.submitRendGasto = async function () {
  function read(id) {
    const el = document.getElementById(id);
    return el ? (el.value || '').trim() : '';
  }
  const errors = [];
  // Foto del ticket y numero de ticket son OPCIONALES - el vendedor puede
  // cargar un gasto manual sin comprobante (caso GASTO SIN COMPROBANTE).
  [
    'rg-desc',
    'rg-modoPago',
    'rg-moneda',
    'rg-tipoGasto',
    'rg-importe',
    'rg-divGasto',
    'rg-obs',
  ].forEach((id) => {
    if (!read(id)) errors.push(id.replace('rg-', ''));
  });
  if (errors.length) {
    alert('Faltan: ' + errors.join(', '));
    return;
  }
  // v758 (2026-08-31): mismo check que submitRendSolicitud. Importe > 0 obligatorio
  // porque Power Automate SharePoint column es Number/double y falla con 0/vacio.
  const importeGastoNum = parseFloat(read('rg-importe'));
  if (!Number.isFinite(importeGastoNum) || importeGastoNum <= 0) {
    alert('El importe tiene que ser mayor a 0. Cargalo antes de enviar.');
    const el = document.getElementById('rg-importe');
    if (el) el.focus();
    return;
  }
  // v308+: Diego (y otros directores del area en SELF_APPROVE_RENDICIONES_EMAILS)
  // rinde directo sin approver externo. La rendicion queda status='approved'
  // desde el submit y no se notifica a nadie mas.
  const selfApprove = isSelfApproverForRendiciones();
  let approver;
  if (selfApprove) {
    approver = {
      uid: currentUser.uid,
      email: currentUser.email || '',
      name: (currentUser.displayName || currentUser.email || '') + ' (auto, director)',
    };
    if (!confirm('Registrar este gasto (auto-aprobado como director del area)?')) return;
  } else {
    approver = await resolveMyRendicionesApprover();
    if (!approver) {
      alert(
        'No tenes un responsable de rendiciones asignado. Pedile a Mariano que lo configure en el Panel Usuarios.'
      );
      return;
    }
    if (
      !confirm('Enviar este gasto a "' + (approver.name || approver.email) + '" para aprobacion?')
    )
      return;
  }
  const importe = importeGastoNum;
  const importeUsd = parseFloat(read('rg-importeUsd')) || 0;
  // v308+: la foto del ticket ahora se sube a Firebase Storage (no embebida
  // base64 en Firestore). Guardamos solo la URL en fotoTicketUrl para que:
  // (a) el doc Firestore pese ~1KB en vez de 50-500KB
  // (b) Power BI Import mode no explote VertiPaq al escalar
  // Retro-compat: docs viejos siguen con fotoTicket base64; los renderers
  // priorizan fotoTicketUrl y caen a fotoTicket si no existe.
  const btn = document.querySelector('#rd-gasto-form .btn-confirm');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Subiendo foto...';
  }
  let fotoTicketUrl = '';
  const _comp = datosComprobante(rdGastoFoto);
  if (_comp) {
    try {
      fotoTicketUrl = await uploadRendicionFotoToStorage(rdGastoFoto, currentUser.uid);
    } catch (e) {
      console.error('upload foto ticket', e);
      alert(
        'Error subiendo la foto del ticket: ' +
          (e.message || e) +
          '\n\nEl gasto NO se envio. Reintenta.'
      );
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Enviar gasto a aprobacion';
      }
      return;
    }
  }
  const data = {
    tipo: 'gasto',
    numeroTicket: read('rg-numero'),
    descripcion: read('rg-desc'), // dropdown: COMBUSTIBLE / COMIDA / HOSPEDAJE / PEAJE / TRASLADO / OTROS
    modoPago: read('rg-modoPago'), // dropdown: RECARGABLE / CORPORATIVA / EFECTIVO
    moneda: read('rg-moneda'), // dropdown: PESOS / DOLARES / OTRAS MONEDAS
    tipoGasto: read('rg-tipoGasto'), // dropdown: GASTO CON COMPROBANTE / GASTO SIN COMPROBANTE / FACTURA A
    importe: importe,
    importeUsd: importeUsd,
    divisionGasto: read('rg-divGasto'), // dropdown: GASTO LOCAL / GASTO REGIONAL
    observaciones: read('rg-obs'),
    fotoTicketUrl: fotoTicketUrl, // v308+: URL de Storage, no base64
    fotoTicketTipo: fotoTicketUrl && _comp ? _comp.tipo : '', // 2026-12-22: 'pdf' o 'imagen'
    ownerUid: currentUser.uid,
    ownerEmail: currentUser.email || '',
    ownerName: currentUser.displayName || currentUser.email || '',
    vendor: assignedVendor || null,
    approverUid: approver.uid,
    approverEmail: approver.email,
    status: selfApprove ? 'approved' : 'pending_approval',
    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
    // v857+ (2026-09-09) anti-duplicados: popular ticketNormalizado (el CF
    // trigger tambien lo pobla, pero ganamos 1 write si lo mandamos ya listo).
    ticketNormalizado: normalizarTicket(read('rg-numero')),
  };
  // v857+ anti-duplicados pre-check.
  // v1115+ (2026-09-30): permitir override como EXCEPCIÓN cuando el user
  // confirma que es un caso legítimo (ej: rendición anterior con problema,
  // corrección de datos, dos consumos con mismo ticket, etc). El override
  // agrega flags al doc para trazabilidad y el approver recibe el flag en
  // el email para que sepa que es una excepción autorizada.
  const dupCheck = await _antidupPreCheck(data);
  let excepcionData = null;
  if (dupCheck && dupCheck.match.strength === 'strong') {
    const confirmExc = confirm(
      'DUPLICADO DETECTADO\n\n' +
        'Ya existe una rendicion con el mismo ticket + importe cargada por vos ' +
        'en los ultimos 90 dias:\n\n' +
        _fmtRendicionDuplicada(dupCheck.existing) +
        '\n\n¿Es un caso legítimo (ej: rendición anterior salió mal, corrección, ' +
        'dos consumos distintos con mismo ticket)?\n\n' +
        '• CANCELAR → no se envía (evita doble pago)\n' +
        '• OK → registrar como EXCEPCIÓN y enviar a ' +
        (approver.name || approver.email) +
        ' para aprobación'
    );
    if (!confirmExc) {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Enviar gasto a aprobacion';
      }
      return;
    }
    const motivo = prompt(
      'Motivo de la excepción (obligatorio para trazabilidad):\n\n' +
        'Ejemplo: "Rendición anterior salió con error, re-cargo con datos correctos"',
      ''
    );
    if (!motivo || !motivo.trim()) {
      alert('Excepción cancelada: se requiere motivo.');
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Enviar gasto a aprobacion';
      }
      return;
    }
    excepcionData = {
      excepcionDuplicado: true,
      excepcionMotivo: motivo.trim(),
      excepcionAutorizadaPor: currentUser.email || currentUser.uid,
      excepcionAutorizadaAt: firebase.firestore.FieldValue.serverTimestamp(),
      duplicadoAnteriorId:
        (dupCheck.existing && (dupCheck.existing.id || dupCheck.existing._fsId)) || null,
    };
    // Agregar el motivo a las observaciones para que Pablo lo vea en el email.
    data.observaciones =
      (data.observaciones ? data.observaciones + '\n\n' : '') +
      '[EXCEPCIÓN DUPLICADO] ' +
      motivo.trim();
  }
  if (excepcionData) {
    Object.assign(data, excepcionData);
  }
  if (dupCheck && dupCheck.match.strength === 'weak') {
    const ok = confirm(
      'POSIBLE DUPLICADO (mismo proveedor + mismo importe + misma fecha)\n\n' +
        'Rendicion existente:\n' +
        _fmtRendicionDuplicada(dupCheck.existing) +
        '\n\nEste gasto puede ser legitimo (ej: dos peajes del mismo dia). ' +
        '¿Confirmas que NO es duplicado y queres enviarlo igual?'
    );
    if (!ok) {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Enviar gasto a aprobacion';
      }
      return;
    }
    // Flag para audit — el aprobador ve que fue advertido y confirmado.
    data.duplicateWarningAcknowledged = true;
    data.duplicateWarningReason = dupCheck.match.reason;
  }
  if (selfApprove) {
    // v308+: auto-aprobado (Diego director). Poblar campos de aprobacion
    // como si el propio owner fuese el approver.
    data.approvedAt = firebase.firestore.FieldValue.serverTimestamp();
    data.approvedBy = currentUser.uid;
    data.approvedByEmail = currentUser.email || '';
    data.approvalNote = 'Auto-aprobada (director del area)';
  }
  if (btn) {
    btn.textContent = selfApprove ? 'Registrando...' : 'Enviando...';
  }
  try {
    const ref = await fbDb.collection('rendiciones').add(data);
    if (!selfApprove) {
      await notifyRendicionApprover(
        approver,
        'Nuevo gasto: ' + data.descripcion,
        'Vendedor: ' +
          (data.ownerName || data.ownerEmail) +
          '\nImporte: ' +
          data.importe +
          ' ' +
          data.moneda +
          '\nTicket: ' +
          data.numeroTicket +
          '\nDescripción: ' +
          data.descripcion +
          '\nTipo: ' +
          data.tipoGasto,
        ref.id
      );
    }
    showSyncTag(
      selfApprove
        ? 'Gasto registrado (auto-aprobado)'
        : 'Gasto enviado a ' + (approver.name || approver.email)
    );
    document.getElementById('rd-gasto-form').reset();
    rdGastoFoto = null;
    rdGastoFotoNombre = '';
    refreshRendFotoGrid();
    setRendSubtab('mias');
  } catch (e) {
    console.error('submit gasto', e);
    alert('Error: ' + (e.message || e));
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Enviar gasto a aprobacion';
    }
  }
};

function renderMisRendiciones() {
  const cont = document.getElementById('rd-mias-list');
  if (!cont) return;
  if (!misRendiciones.length) {
    cont.innerHTML = '<div class="notif-empty">No tenes rendiciones cargadas todavia.</div>';
    return;
  }
  let html = '';
  misRendiciones.forEach((r) => {
    const stCls =
      r.status === 'approved' ? 'approved' : r.status === 'rejected' ? 'rejected' : 'pending';
    const stLbl =
      r.status === 'approved'
        ? 'Aprobada'
        : r.status === 'rejected'
          ? 'Rechazada'
          : 'Pendiente de aprobacion';
    const dt = r.createdAt ? (r.createdAt.toDate ? r.createdAt.toDate() : null) : null;
    const dtStr = dt ? dt.toLocaleString('es-AR') : '';
    const tipoTag = r.tipo === 'gasto' ? 'GASTO' : 'SOLICITUD';
    const ttl =
      r.tipo === 'gasto'
        ? (r.descripcion || '-') + ' · ' + (r.tipoGasto || '')
        : (r.tipoOperacion || '-') + ' · ' + (r.motivo || '');
    const rId = r._fsId || r._id || r.id || '';
    // Card clickeable -> abre modal con detalle completo (incluye foto del
    // ticket / adjunto). Reutiliza openRendicionDetail que ya usa el admin
    // desde notificaciones. Sin approver buttons porque somos el owner.
    html +=
      '<div class="rd-mias-card ' +
      stCls +
      '" onclick="openRendicionDetail(\'' +
      escapeAttr(rId) +
      '\')" style="cursor:pointer" title="Tocar para ver el detalle y el ticket">';
    html += '<h5><span class="rd-tipo-tag">' + tipoTag + '</span>' + escapeHtml(ttl) + '</h5>';
    html +=
      '<div class="rd-meta">Importe: <b>' +
      (r.importe || 0).toLocaleString('es-AR') +
      ' ' +
      escapeHtml(r.moneda || '') +
      '</b>';
    if (r.tipo === 'gasto') html += ' &middot; Ticket: ' + escapeHtml(r.numeroTicket || '');
    html += ' &middot; ' + escapeHtml(dtStr) + '</div>';
    html += '<div><span class="rd-status">' + stLbl + '</span></div>';
    if (r.status === 'rejected' && r.rejectedReason)
      html +=
        '<div style="font-size:10px;color:var(--color-danger-strong);margin-top:4px"><b>Motivo:</b> ' +
        escapeHtml(r.rejectedReason) +
        '</div>';
    html +=
      '<div style="font-size:10px;color:#0891b2;margin-top:6px;font-weight:700">Tocar para ver detalle y comprobante &rarr;</div>';
    html += '</div>';
  });
  cont.innerHTML = html;
}

// v289+: gestion "TODAS LAS RENDICIONES" para admin/gerente.
// Reutiliza openRendicionDetail (que ya usa el vendedor en "Mis rendiciones"
// y el approver desde notifications) para mostrar el detalle completo con
// foto del ticket / adjunto.
let todasRendiciones = [];
if (typeof window.unsubTodasRendiciones === 'undefined') window.unsubTodasRendiciones = null;
let todasRendFilter = 'all'; // all | approved | pending_approval | rejected

function ensureTodasRendicionesListener() {
  if (unsubTodasRendiciones || !currentUser || !fbDb) return;
  if (userRole !== 'admin' && userRole !== 'gerente') return;
  // Sin filtro por owner - trae TODAS las rendiciones. Las Rules de
  // /rendiciones ya permiten read para isReader() (incluye admin/gerente).
  window.unsubTodasRendiciones = fbDb.collection('rendiciones').onSnapshot(
    (qs) => {
      todasRendiciones = [];
      qs.forEach((d) => todasRendiciones.push(Object.assign({ _fsId: d.id }, d.data())));
      // Ordenar por fecha desc.
      todasRendiciones.sort((a, b) => {
        // v563: mismo fix que misRendiciones — fallback Infinity para docs
        // con serverTimestamp() pendiente.
        const ta = a.createdAt && a.createdAt.toDate ? a.createdAt.toDate().getTime() : Infinity;
        const tb = b.createdAt && b.createdAt.toDate ? b.createdAt.toDate().getTime() : Infinity;
        return tb - ta;
      });
      // Actualizar contadores por estado.
      const cntAll = todasRendiciones.length;
      const cntApproved = todasRendiciones.filter((r) => r.status === 'approved').length;
      const cntPending = todasRendiciones.filter((r) => r.status === 'pending_approval').length;
      const cntRejected = todasRendiciones.filter((r) => r.status === 'rejected').length;
      const e1 = document.getElementById('rd-todas-count-all');
      if (e1) e1.textContent = cntAll;
      const e2 = document.getElementById('rd-todas-count-approved');
      if (e2) e2.textContent = cntApproved;
      const e3 = document.getElementById('rd-todas-count-pending');
      if (e3) e3.textContent = cntPending;
      const e4 = document.getElementById('rd-todas-count-rejected');
      if (e4) e4.textContent = cntRejected;
      // Badge en la sub-tab (total).
      const badge = document.getElementById('rd-sub-count-todas');
      if (badge) badge.textContent = cntAll;
      renderTodasRendiciones();
    },
    (err) => console.warn('todasRendiciones listener', err)
  );
}

window.setTodasRendFilter = function (f) {
  todasRendFilter = f || 'all';
  document.querySelectorAll('.rd-todas-filter').forEach((b) => {
    const active = b.dataset.rdfilter === todasRendFilter;
    b.classList.toggle('active', active);
    // Cuando esta activa, ponerla en marron. Sino, borde de color segun estado.
    if (active) {
      b.style.background = '#7c2d12';
      b.style.color = '#fff';
      b.style.borderColor = '#7c2d12';
    } else {
      b.style.background = '#fff';
      if (b.dataset.rdfilter === 'approved') {
        b.style.color = '#166534';
        b.style.borderColor = '#86efac';
      } else if (b.dataset.rdfilter === 'pending_approval') {
        b.style.color = '#92400e';
        b.style.borderColor = '#fbbf24';
      } else if (b.dataset.rdfilter === 'rejected') {
        b.style.color = '#991b1b';
        b.style.borderColor = '#fca5a5';
      } else {
        b.style.color = '#7c2d12';
        b.style.borderColor = '#7c2d12';
      }
    }
  });
  renderTodasRendiciones();
};

function renderTodasRendiciones() {
  // v1116: Disparador Manual (admin/gerente only). Render lazy en cada
  // llamada — el userRole puede cambiar durante la sesion.
  renderDisparadorManualBtn();

  const cont = document.getElementById('rd-todas-list');
  if (!cont) return;
  if (!todasRendiciones.length) {
    cont.innerHTML =
      '<div class="notif-empty">No hay rendiciones cargadas todavia en toda la organizacion.</div>';
    return;
  }
  // Aplicar filtro por estado + buscador.
  const q = ((document.getElementById('rd-todas-search') || {}).value || '').toLowerCase().trim();
  let items = todasRendiciones;
  if (todasRendFilter !== 'all') {
    items = items.filter((r) => r.status === todasRendFilter);
  }
  if (q) {
    items = items.filter((r) => {
      const s = [
        r.ownerName || '',
        r.ownerEmail || '',
        r.descripcion || '',
        r.numeroTicket || '',
        r.motivo || '',
        r.tipoGasto || '',
        r.tipoOperacion || '',
        r.observaciones || '',
      ]
        .join(' ')
        .toLowerCase();
      return s.indexOf(q) >= 0;
    });
  }
  if (!items.length) {
    cont.innerHTML =
      '<div class="notif-empty">No hay rendiciones que coincidan con el filtro / busqueda.</div>';
    return;
  }
  let html = '';
  items.forEach((r) => {
    const isDupDetected = r.status === 'duplicado_detectado';
    const stCls = isDupDetected
      ? 'rejected' // reusa el styling rojo de rejected para el banner
      : r.status === 'approved'
        ? 'approved'
        : r.status === 'rejected'
          ? 'rejected'
          : 'pending';
    const stLbl = isDupDetected
      ? 'DUPLICADO DETECTADO'
      : r.status === 'approved'
        ? 'Aprobada'
        : r.status === 'rejected'
          ? 'Rechazada'
          : 'Pendiente de aprobacion';
    const dt = r.createdAt && r.createdAt.toDate ? r.createdAt.toDate() : null;
    const dtStr = dt ? dt.toLocaleString('es-AR') : '';
    const tipoTag = r.tipo === 'gasto' ? 'GASTO' : 'SOLICITUD';
    const ttl =
      r.tipo === 'gasto'
        ? (r.descripcion || '-') + ' · ' + (r.tipoGasto || '')
        : (r.tipoOperacion || '-') + ' · ' + (r.motivo || '');
    const rId = r._fsId || r._id || r.id || '';
    const vendorLbl = r.ownerName || r.ownerEmail || '(sin owner)';
    html +=
      '<div class="rd-mias-card ' +
      stCls +
      '" onclick="openRendicionDetail(\'' +
      escapeAttr(rId) +
      '\')" style="cursor:pointer' +
      (isDupDetected ? ';border-left:4px solid #dc2626;background:#fef2f2' : '') +
      '" title="Tocar para ver el detalle y el ticket">';
    // v857+: banner rojo sobre cualquier rendicion marcada como duplicado.
    if (isDupDetected) {
      html +=
        '<div style="background:#dc2626;color:#fff;padding:6px 10px;margin:-8px -8px 8px -8px;border-radius:4px 4px 0 0;font-weight:800;font-size:11px;text-transform:uppercase;letter-spacing:.4px">' +
        'Duplicado — no aprobar sin revisar</div>';
      if (r.duplicateOf) {
        html +=
          '<div style="font-size:10px;color:#7f1d1d;margin-bottom:6px"><b>Rendicion original:</b> ' +
          '<a href="#" onclick="event.stopPropagation();openRendicionDetail(\'' +
          escapeAttr(r.duplicateOf) +
          '\');return false" style="color:#0891b2;font-weight:700">' +
          escapeHtml(r.duplicateOf) +
          '</a></div>';
      }
      if (r.duplicateReason) {
        html +=
          '<div style="font-size:10px;color:#7f1d1d;margin-bottom:6px;font-family:var(--font-app)"><b>Match:</b> ' +
          escapeHtml(r.duplicateReason) +
          '</div>';
      }
    }
    // v857+: aviso si el vendedor confirmo un match debil.
    if (r.duplicateWarningAcknowledged) {
      html +=
        '<div style="background:#fef3c7;color:#78350f;padding:4px 8px;margin-bottom:6px;border-radius:3px;font-size:10px;font-weight:600">ADVERTENCIA DEBIL confirmada por el vendedor</div>';
    }
    html +=
      '<div style="font-size:10px;font-weight:800;color:#7c2d12;text-transform:uppercase;letter-spacing:.4px;margin-bottom:4px">' +
      escapeHtml(vendorLbl) +
      '</div>';
    html += '<h5><span class="rd-tipo-tag">' + tipoTag + '</span>' + escapeHtml(ttl) + '</h5>';
    html +=
      '<div class="rd-meta">Importe: <b>' +
      (r.importe || 0).toLocaleString('es-AR') +
      ' ' +
      escapeHtml(r.moneda || '') +
      '</b>';
    if (r.tipo === 'gasto') html += ' &middot; Ticket: ' + escapeHtml(r.numeroTicket || '');
    html += ' &middot; ' + escapeHtml(dtStr) + '</div>';
    html += '<div><span class="rd-status">' + stLbl + '</span></div>';
    if (r.status === 'rejected' && r.rejectedReason)
      html +=
        '<div style="font-size:10px;color:var(--color-danger-strong);margin-top:4px"><b>Motivo:</b> ' +
        escapeHtml(r.rejectedReason) +
        '</div>';
    if (r.status === 'approved' && r.approvedByEmail)
      html +=
        '<div style="font-size:10px;color:var(--color-success);margin-top:4px"><b>Aprobada por:</b> ' +
        escapeHtml(r.approvedByEmail) +
        '</div>';
    html +=
      '<div style="font-size:10px;color:#0891b2;margin-top:6px;font-weight:700">Tocar para ver detalle y comprobante &rarr;</div>';
    html += '</div>';
  });
  cont.innerHTML = html;
}

window.exportMisRendicionesExcel = function () {
  if (typeof XLSX === 'undefined') {
    alert('Libreria XLSX no cargo. Recarga la pagina.');
    return;
  }
  const aprobadas = (misRendiciones || []).filter((r) => r.status === 'approved');
  if (!aprobadas.length) {
    alert('No tenes rendiciones APROBADAS todavia. Solo las aprobadas se incluyen en el Excel.');
    return;
  }
  const gastos = aprobadas.filter((r) => r.tipo === 'gasto');
  const sols = aprobadas.filter((r) => r.tipo === 'solicitud');

  const wb = XLSX.utils.book_new();

  // ===== Hoja "RENDICIÓN" - formato Shimano =====
  // Estructura del original:
  // r2: titulo "PLANILLA RENDICION"
  // r4: subtitulo "gastos visitas DD-MM-AAAA"
  // r8: headers
  // r9 en adelante: datos
  // Las columnas son: A=FECHA / B=NUMERO TICKET / C=DESCRIPCION / D=MODO PAGO / E=MONEDA / F=TIPO GASTO / G=IMPORTE / H=DIVISION GASTO / I=OBSERVACIONES
  const today = new Date();
  const dd = String(today.getDate()).padStart(2, '0');
  const mm = String(today.getMonth() + 1).padStart(2, '0');
  const yyyy = today.getFullYear();
  const fechaArg = dd + '-' + mm + '-' + yyyy;

  const aoa = [];
  while (aoa.length < 1) aoa.push([]); // r1 vacia
  aoa.push(['', 'PLANILLA RENDICIÓN']); // r2
  aoa.push([]); // r3
  aoa.push(['', '', '', 'gastos visitas ' + fechaArg]); // r4
  aoa.push([]);
  aoa.push([]);
  aoa.push([]); // r5-r7
  // r8: headers (col A vacia para mantener el shift que tiene el original)
  aoa.push([
    'FECHA',
    'NUMERO DE TICKET',
    'DESCRIPCIÓN',
    'MODO DE PAGO',
    'MONEDA',
    'TIPO DE GASTO',
    'IMPORTE',
    'DIVISIÓN GASTO',
    'OBSERVACIONES',
  ]);
  // Filas de datos
  gastos.forEach((r) => {
    const dt = r.createdAt && r.createdAt.toDate ? r.createdAt.toDate() : null;
    aoa.push([
      dt
        ? String(dt.getDate()).padStart(2, '0') +
          '-' +
          String(dt.getMonth() + 1).padStart(2, '0') +
          '-' +
          dt.getFullYear()
        : '',
      r.numeroTicket || '',
      r.descripcion || '',
      r.modoPago || '',
      r.moneda || '',
      r.tipoGasto || '',
      r.importe || 0,
      r.divisionGasto || '',
      r.observaciones || '',
    ]);
  });
  // Total al final
  if (gastos.length) {
    aoa.push([]);
    const totalPesos = gastos
      .filter((g) => g.moneda === 'PESOS')
      .reduce((s, g) => s + (parseFloat(g.importe) || 0), 0);
    const totalDolares = gastos
      .filter((g) => g.moneda === 'DOLARES')
      .reduce((s, g) => s + (parseFloat(g.importe) || 0), 0);
    aoa.push(['', '', '', '', '', 'TOTAL PESOS', totalPesos, '', '']);
    if (totalDolares > 0) aoa.push(['', '', '', '', '', 'TOTAL DÓLARES', totalDolares, '', '']);
    aoa.push(['', '', '', '', '', 'CANT. TICKETS', gastos.length, '', '']);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [
    { wch: 12 },
    { wch: 18 },
    { wch: 18 },
    { wch: 15 },
    { wch: 14 },
    { wch: 24 },
    { wch: 14 },
    { wch: 18 },
    { wch: 35 },
  ];
  // Merge del titulo PLANILLA RENDICIÓN (B2:H2)
  ws['!merges'] = [
    { s: { r: 1, c: 1 }, e: { r: 1, c: 7 } },
    { s: { r: 3, c: 3 }, e: { r: 3, c: 7 } },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'RENDICIÓN');

  // ===== Hoja "Solicitudes / Anticipos" =====
  if (sols.length) {
    const solRows = sols.map((r) => {
      const dt = r.createdAt && r.createdAt.toDate ? r.createdAt.toDate() : null;
      return {
        Fecha: dt
          ? String(dt.getDate()).padStart(2, '0') +
            '-' +
            String(dt.getMonth() + 1).padStart(2, '0') +
            '-' +
            dt.getFullYear()
          : '',
        'Solicitado por': r.solicitadoPor || '',
        'Tipo operación': r.tipoOperacion || '',
        'Motivo / evento': r.motivo || '',
        Importe: r.importe || 0,
        Moneda: r.moneda || '',
        Observaciones: r.observaciones || '',
        Estado: r.estadoSolicitud || '',
        'Aprobado por': r.approvedByEmail || '',
      };
    });
    const wsS = XLSX.utils.json_to_sheet(solRows);
    wsS['!cols'] = [
      { wch: 12 },
      { wch: 30 },
      { wch: 22 },
      { wch: 35 },
      { wch: 14 },
      { wch: 14 },
      { wch: 35 },
      { wch: 12 },
      { wch: 28 },
    ];
    XLSX.utils.book_append_sheet(wb, wsS, 'Solicitudes');
  }

  // ===== Hoja "Desplegable" - listas de validación (referencia para receptor) =====
  const desplegable = [
    ['MODO DE PAGO', '', 'MONEDA', '', 'TIPO DE GASTO', '', 'DESCRIPCIÓN', '', 'DIVISIÓN GASTO'],
    ['RECARGABLE', '', 'PESOS', '', 'GASTO CON COMPROBANTE', '', 'COMBUSTIBLE', '', 'GASTO LOCAL'],
    ['CORPORATIVA', '', 'DÓLARES', '', 'GASTO SIN COMPROBANTE', '', 'COMIDA', '', 'GASTO REGIONAL'],
    ['EFECTIVO', '', 'OTRAS MONEDAS', '', 'FACTURA A', '', 'HOSPEDAJE', '', ''],
    ['', '', '', '', '', '', 'PEAJE', '', ''],
    ['', '', '', '', '', '', 'TRASLADO', '', ''],
    ['', '', '', '', '', '', 'OTROS', '', ''],
  ];
  const wsD = XLSX.utils.aoa_to_sheet(desplegable);
  wsD['!cols'] = [
    { wch: 22 },
    { wch: 2 },
    { wch: 16 },
    { wch: 2 },
    { wch: 24 },
    { wch: 2 },
    { wch: 16 },
    { wch: 2 },
    { wch: 18 },
  ];
  XLSX.utils.book_append_sheet(wb, wsD, 'Desplegable');

  // Nombre archivo en formato Shimano
  const MESES_NOMBRE = [
    'ENERO',
    'FEBRERO',
    'MARZO',
    'ABRIL',
    'MAYO',
    'JUNIO',
    'JULIO',
    'AGOSTO',
    'SEPTIEMBRE',
    'OCTUBRE',
    'NOVIEMBRE',
    'DICIEMBRE',
  ];
  const fname =
    'RENDICION DE GASTOS ' + dd + ' DE ' + MESES_NOMBRE[today.getMonth()] + ' ' + yyyy + '.xlsx';
  XLSX.writeFile(wb, fname);
  showSyncTag('Excel descargado: ' + aprobadas.length + ' rendiciones');
};

// Aprobacion desde notif (gerente)
window.openRendicionDetail = async function (rendId, notifId) {
  if (!rendId) {
    alert('Rendicion no encontrada.');
    return;
  }
  try {
    const snap = await fbDb.collection('rendiciones').doc(rendId).get();
    if (!snap.exists) {
      alert('La rendicion ya no existe.');
      return;
    }
    const r = Object.assign({ _id: rendId }, snap.data());
    const c = document.getElementById('ca-detail-content');
    // La ventana se comparte con el alta de clientes: cada uno pone su título.
    const titulo = document.querySelector('#ca-detail-modal h2');
    if (titulo) titulo.textContent = 'Detalle de rendición';
    let h =
      '<div style="padding:18px 20px;font-size:12px;color:var(--text-primary);line-height:1.6">';
    h +=
      '<h4 style="font-size:12px;color:#be185d;text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px;padding-bottom:5px;border-bottom:1.5px solid #fbcfe8">Datos</h4>';
    if (r.tipo === 'gasto') {
      h += '<div style="display:grid;grid-template-columns:repeat(2,1fr);gap:6px 14px">';
      h += '<div><b>Ticket #:</b> ' + escapeHtml(r.numeroTicket || '') + '</div>';
      h += '<div><b>Descripci&oacute;n:</b> ' + escapeHtml(r.descripcion || '') + '</div>';
      h += '<div><b>Modo pago:</b> ' + escapeHtml(r.modoPago || '') + '</div>';
      h += '<div><b>Moneda:</b> ' + escapeHtml(r.moneda || '') + '</div>';
      h += '<div><b>Tipo de gasto:</b> ' + escapeHtml(r.tipoGasto || '') + '</div>';
      h += '<div><b>Divisi&oacute;n:</b> ' + escapeHtml(r.divisionGasto || '') + '</div>';
      h +=
        '<div><b>Importe:</b> ' +
        (r.importe || 0).toLocaleString('es-AR') +
        ' ' +
        escapeHtml(r.moneda || '') +
        '</div>';
      // v404 (2026-08-05): reemplazado "Importe USD" por "Fecha" DD.MM.YYYY.
      const _fechaStr = (() => {
        const d = r.createdAt && r.createdAt.toDate ? r.createdAt.toDate() : null;
        if (!d) return '-';
        return (
          String(d.getDate()).padStart(2, '0') +
          '.' +
          String(d.getMonth() + 1).padStart(2, '0') +
          '.' +
          d.getFullYear()
        );
      })();
      h += '<div><b>Fecha:</b> ' + _fechaStr + '</div>';
      h +=
        '<div style="grid-column:1/-1"><b>Observaciones:</b> ' +
        escapeHtml(r.observaciones || '') +
        '</div>';
      h += '</div>';
      // v308+: preferir fotoTicketUrl (Firebase Storage) sobre fotoTicket
      // (base64 legacy). Docs viejos siguen funcionando via fallback.
      // sec 2026-11-24: src saneado (solo data:image/* o https:).
      const _pdfHref = esComprobantePdf(r) ? safeDownloadHref(r.fotoTicketUrl) : '';
      const _tSrc = _pdfHref ? '' : safeImgSrc(r.fotoTicketUrl || r.fotoTicket || '');
      if (_pdfHref)
        h +=
          '<div style="margin-top:10px"><b>Factura:</b> <a href="' +
          _pdfHref +
          '" target="_blank" rel="noopener" style="font-weight:700">Abrir PDF</a></div>';
      if (_tSrc)
        h +=
          '<div style="margin-top:10px"><b>Ticket:</b><br><img src="' +
          _tSrc +
          '" id="rd-ticket-img" style="max-width:300px;border-radius:6px;border:1px solid var(--border-subtle);cursor:pointer" onclick="openImgViewer(\'rd-ticket-img\')"/></div>';
    } else {
      h += '<div style="display:grid;grid-template-columns:repeat(2,1fr);gap:6px 14px">';
      h +=
        '<div><b>Tipo:</b> SOLICITUD</div><div><b>Tipo op:</b> ' +
        escapeHtml(r.tipoOperacion || '') +
        '</div>';
      h += '<div><b>Solicitado por:</b> ' + escapeHtml(r.solicitadoPor || '') + '</div>';
      h += '<div><b>Estado solicitud:</b> ' + escapeHtml(r.estadoSolicitud || '') + '</div>';
      h +=
        '<div><b>Importe:</b> ' +
        (r.importe || 0).toLocaleString('es-AR') +
        ' ' +
        escapeHtml(r.moneda || '') +
        '</div>';
      h += '<div></div>';
      h += '<div style="grid-column:1/-1"><b>Motivo:</b> ' + escapeHtml(r.motivo || '') + '</div>';
      h +=
        '<div style="grid-column:1/-1"><b>Obs:</b> ' + escapeHtml(r.observaciones || '') + '</div>';
      h += '</div>';
      if (r.adjunto && r.adjunto.data) {
        const isImg = r.adjunto.type && r.adjunto.type.startsWith('image/');
        h +=
          '<div style="margin-top:10px"><b>Adjunto:</b> ' +
          escapeHtml(r.adjunto.name || '') +
          '<br>';
        const _adjImg = isImg ? safeImgSrc(r.adjunto.data) : '';
        const _adjHref = isImg ? '' : safeDownloadHref(r.adjunto.data);
        if (_adjImg)
          h +=
            '<img src="' +
            _adjImg +
            '" id="rd-adj-img" style="max-width:300px;border-radius:6px;border:1px solid var(--border-subtle);cursor:pointer" onclick="openImgViewer(\'rd-adj-img\')"/>';
        else if (_adjHref)
          h +=
            '<a href="' +
            _adjHref +
            '" download="' +
            escapeAttr(r.adjunto.name || 'adjunto') +
            '" style="color:#0891b2;font-weight:700">&#11015; Descargar</a>';
        h += '</div>';
      }
    }
    h +=
      '<div style="margin-top:12px;font-size:11px;color:var(--text-muted)">Vendedor: <b>' +
      escapeHtml(r.ownerName || r.ownerEmail || '') +
      '</b></div>';
    if (r.status === 'rejected')
      h +=
        '<div style="background:var(--color-danger-bg);border:1px solid #fca5a5;border-radius:4px;padding:8px;margin-top:8px;color:var(--color-danger-strong)"><b>RECHAZADA</b> por ' +
        escapeHtml(r.rejectedByEmail || '') +
        '. Motivo: ' +
        escapeHtml(r.rejectedReason || '-') +
        '</div>';
    if (r.status === 'approved')
      h +=
        '<div style="background:var(--color-success-bg);border:1px solid #86efac;border-radius:4px;padding:8px;margin-top:8px;color:var(--color-success)"><b>APROBADA</b> por ' +
        escapeHtml(r.approvedByEmail || '') +
        '</div>';
    // Autorizacion: soy el approverUid guardado en el doc, o admin.
    const iAmApprover = r.approverUid === currentUser.uid || userRole === 'admin';
    if (r.status === 'pending_approval' && iAmApprover) {
      h +=
        '<div style="display:flex;gap:10px;margin-top:16px;padding-top:14px;border-top:1px solid var(--border-subtle)">';
      h +=
        '<button class="qmodal-btn primary" style="flex:1" onclick="approveRendicion(\'' +
        escapeAttr(rendId) +
        "','" +
        escapeAttr(notifId || '') +
        '\')">Aprobar</button>';
      h +=
        '<button class="qmodal-btn danger" style="flex:1" onclick="rejectRendicion(\'' +
        escapeAttr(rendId) +
        "','" +
        escapeAttr(notifId || '') +
        '\')">Rechazar</button>';
      h += '</div>';
    }
    h += '</div>';
    c.innerHTML = h;
    document.getElementById('ca-detail-modal').classList.add('open');
  } catch (e) {
    console.error('open rend detail', e);
    alert('Error: ' + (e.message || e));
  }
};

window.approveRendicion = async function (rendId, notifId) {
  if (!confirm('Confirmar aprobacion?')) return;
  try {
    // v531 (2026-08-18): optimistic update - antes el user tenia que
    // refrescar para ver la rendicion pasar a APROBADA porque el
    // snapshot Firestore llega despues del render. Ahora actualizamos
    // los caches locales y re-renderamos inmediato.
    const localApproved = {
      status: 'approved',
      approvedBy: currentUser.uid,
      approvedByEmail: currentUser.email || '',
    };
    if (typeof todasRendiciones !== 'undefined' && todasRendiciones) {
      const t = todasRendiciones.find((r) => (r._fsId || r.id) === rendId);
      if (t) Object.assign(t, localApproved);
    }
    if (typeof misRendiciones !== 'undefined' && misRendiciones) {
      const m = misRendiciones.find((r) => (r._fsId || r.id) === rendId);
      if (m) Object.assign(m, localApproved);
    }
    try {
      renderTodasRendiciones();
    } catch (_e) {}
    try {
      if (typeof renderMisRendiciones === 'function') renderMisRendiciones();
    } catch (_e) {}
    await fbDb
      .collection('rendiciones')
      .doc(rendId)
      .update({
        status: 'approved',
        approvedBy: currentUser.uid,
        approvedByEmail: currentUser.email || '',
        approvedAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
    const snap = await fbDb.collection('rendiciones').doc(rendId).get();
    const r = snap.data() || {};
    if (r.ownerUid) {
      await fbDb.collection('notifications').add({
        type: 'rendicion_approval_ack',
        fromUid: currentUser.uid,
        fromEmail: currentUser.email || '',
        fromName: currentUser.displayName || currentUser.email || '',
        targetUid: r.ownerUid,
        title: 'Rendicion APROBADA',
        message: 'Tu rendicion fue aprobada y queda lista para exportar al Excel.',
        rendicionId: rendId,
        status: 'unread',
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
    }
    if (notifId) {
      try {
        await fbDb
          .collection('notifications')
          .doc(notifId)
          .update({ status: 'done', doneAt: firebase.firestore.FieldValue.serverTimestamp() });
      } catch (_e) {}
    }
    showSyncTag('Rendicion aprobada');
    closeClientApplicationDetail();
  } catch (e) {
    console.error('approve rend', e);
    alert('Error: ' + (e.message || e));
  }
};

window.rejectRendicion = async function (rendId, notifId) {
  const reason = prompt('Motivo del rechazo (se notifica al vendedor):', '');
  if (reason === null) return;
  if (!reason.trim()) {
    alert('Tenes que indicar un motivo.');
    return;
  }
  try {
    // v531: optimistic update (idem approveRendicion).
    const localRejected = {
      status: 'rejected',
      rejectedBy: currentUser.uid,
      rejectedByEmail: currentUser.email || '',
      rejectedReason: reason.trim(),
    };
    if (typeof todasRendiciones !== 'undefined' && todasRendiciones) {
      const t = todasRendiciones.find((r) => (r._fsId || r.id) === rendId);
      if (t) Object.assign(t, localRejected);
    }
    if (typeof misRendiciones !== 'undefined' && misRendiciones) {
      const m = misRendiciones.find((r) => (r._fsId || r.id) === rendId);
      if (m) Object.assign(m, localRejected);
    }
    try {
      renderTodasRendiciones();
    } catch (_e) {}
    try {
      if (typeof renderMisRendiciones === 'function') renderMisRendiciones();
    } catch (_e) {}
    await fbDb
      .collection('rendiciones')
      .doc(rendId)
      .update({
        status: 'rejected',
        rejectedBy: currentUser.uid,
        rejectedByEmail: currentUser.email || '',
        rejectedReason: reason.trim(),
        rejectedAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
    const snap = await fbDb.collection('rendiciones').doc(rendId).get();
    const r = snap.data() || {};
    if (r.ownerUid) {
      await fbDb.collection('notifications').add({
        type: 'rendicion_approval_ack',
        fromUid: currentUser.uid,
        fromEmail: currentUser.email || '',
        fromName: currentUser.displayName || currentUser.email || '',
        targetUid: r.ownerUid,
        title: 'Rendicion RECHAZADA',
        message: 'Tu rendicion fue rechazada.\nMotivo: ' + reason.trim(),
        rendicionId: rendId,
        status: 'unread',
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      });
    }
    if (notifId) {
      try {
        await fbDb
          .collection('notifications')
          .doc(notifId)
          .update({ status: 'done', doneAt: firebase.firestore.FieldValue.serverTimestamp() });
      } catch (_e) {}
    }
    showSyncTag('Rendicion rechazada');
    closeClientApplicationDetail();
  } catch (e) {
    console.error('reject rend', e);
    alert('Error: ' + (e.message || e));
  }
};

// === Exports a window para callers cross-scope ===
// v1116 F3C — Disparador Manual del workflow send-rendiciones-email.yml
function _canDispatchRendicionesEmail() {
  try {
    const role = window.userRole || '';
    const email = ((window.currentUser && window.currentUser.email) || '').toLowerCase();
    return (
      role === 'admin' ||
      role === 'gerente' ||
      email === 'mariano.erbino@shimano.com.ar' ||
      email === 'erbinomariano@gmail.com'
    );
  } catch {
    return false;
  }
}

function renderDisparadorManualBtn() {
  const cont = document.getElementById('rd-disparador-container');
  if (!cont) return;
  if (!_canDispatchRendicionesEmail()) {
    cont.textContent = '';
    return;
  }
  cont.innerHTML = _btnDisparadorHtml();
}

function _btnDisparadorHtml() {
  return (
    '<button onclick="openDisparadorManualModal()" style="width:100%;padding:10px 14px;background:#7c3aed;color:#fff;border:none;border-radius:6px;font-weight:800;font-size:12px;cursor:pointer;text-transform:uppercase;letter-spacing:.3px;margin-bottom:10px" title="Enviar por email las rendiciones aprobadas que aun no fueron notificadas">' +
    '🔄 Disparador Manual — Enviar aprobadas pendientes de env&iacute;o</button>'
  );
}

window.openDisparadorManualModal = async function () {
  if (!_canDispatchRendicionesEmail()) {
    alert('Solo admin/gerente/Mariano pueden disparar el envío manual.');
    return;
  }
  const existing = document.getElementById('disparador-manual-modal');
  if (existing) existing.remove();
  const el = document.createElement('div');
  el.id = 'disparador-manual-modal';
  el.style.cssText =
    'position:fixed;inset:0;background:rgba(15,23,42,.65);z-index:2100;display:flex;align-items:center;justify-content:center;padding:3vh';
  el.onclick = (ev) => {
    if (ev.target === el) el.remove();
  };
  el.innerHTML = _dispModalShellHtml();
  document.body.appendChild(el);
  try {
    // v1121 fix: sin orderBy para no requerir composite index. Sort client-side.
    const snap = await window.fbDb
      .collection('rendiciones')
      .where('status', '==', 'approved')
      .limit(2000)
      .get();
    /** @type {Array<any>} */
    const pending = [];
    snap.forEach((doc) => {
      const d = doc.data();
      if (!d.notifiedAt) {
        pending.push(Object.assign({ _fsId: doc.id }, d));
      }
    });
    pending.sort((a, b) => {
      const ta = a.createdAt && a.createdAt.toDate ? a.createdAt.toDate().getTime() : 0;
      const tb = b.createdAt && b.createdAt.toDate ? b.createdAt.toDate().getTime() : 0;
      return tb - ta;
    });
    _renderDisparadorManualBody(pending);
  } catch (e) {
    console.error('[disparador] load fail', e);
    const body = document.getElementById('disparador-manual-body');
    if (body) {
      body.textContent = 'Error cargando pendientes: ' + ((e && e.message) || String(e));
      body.style.color = '#dc2626';
    }
  }
};

function _renderDisparadorManualBody(pending) {
  const body = document.getElementById('disparador-manual-body');
  if (!body) return;
  if (!pending.length) {
    body.innerHTML = _dispEmptyHtml();
    return;
  }
  const totalArs = pending
    .filter((r) => (r.moneda || 'PESOS') === 'PESOS')
    .reduce((s, r) => s + (Number(r.importe) || 0), 0);
  const totalUsd = pending
    .filter((r) => r.moneda === 'DOLARES' || Number(r.importeUsd) > 0)
    .reduce((s, r) => s + (Number(r.importeUsd) || Number(r.importe) || 0), 0);
  const rowsHtml = pending
    .slice(0, 100)
    .map((r) => {
      const dt = r.createdAt && r.createdAt.toDate ? r.createdAt.toDate() : null;
      const dtStr = dt
        ? dt.toLocaleDateString('es-AR', { day: '2-digit', month: 'short', year: '2-digit' })
        : '';
      const desc =
        r.tipo === 'gasto'
          ? (r.descripcion || '-') + ' · ' + (r.tipoGasto || '')
          : (r.tipoOperacion || '-') + ' · ' + (r.motivo || '');
      const owner = r.ownerName || r.ownerEmail || '(sin owner)';
      return (
        '<tr style="border-bottom:1px solid var(--border-subtle)"><td style="padding:6px 8px;font-size:11px;color:var(--text-secondary)">' +
        escapeHtml(dtStr) +
        '</td><td style="padding:6px 8px;font-size:11px;color:var(--text-primary);font-weight:600">' +
        escapeHtml(owner) +
        '</td><td style="padding:6px 8px;font-size:11px;color:var(--text-secondary);max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' +
        escapeHtml(desc) +
        '</td><td style="padding:6px 8px;font-size:11px;text-align:right;color:var(--text-primary);font-variant-numeric:tabular-nums;font-weight:700">' +
        (Number(r.importe) || 0).toLocaleString('es-AR') +
        ' ' +
        escapeHtml(r.moneda || '') +
        '</td></tr>'
      );
    })
    .join('');
  body.style.padding = '0';
  body.innerHTML = _dispBodyHtml(pending.length, totalArs, totalUsd, rowsHtml);
}

function _dispEmptyHtml() {
  return (
    '<div style="padding:40px;text-align:center;color:var(--text-muted)">' +
    '<div style="font-size:48px;margin-bottom:10px">&#10003;</div>' +
    '<div style="font-size:14px;font-weight:700;color:var(--color-success)">No hay rendiciones aprobadas pendientes de env&iacute;o</div>' +
    '<div style="font-size:11px;color:var(--text-muted);margin-top:8px">Todas las rendiciones ya fueron notificadas por el cron o el disparo previo.</div>' +
    '</div>'
  );
}

function _dispBodyHtml(nPending, totalArs, totalUsd, rowsHtml) {
  const usdChip =
    totalUsd > 0
      ? '<div style="flex:1;min-width:140px;padding:10px;background:var(--bg-secondary);border-radius:6px;text-align:center"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">Total USD</div><div style="font-size:20px;font-weight:800;color:var(--text-primary)">$' +
        totalUsd.toLocaleString('es-AR') +
        '</div></div>'
      : '';
  const truncNote =
    nPending > 100
      ? '<div style="font-size:11px;color:var(--text-muted);text-align:center;margin-top:-8px;margin-bottom:12px">Mostrando primeras 100 de ' +
        nPending +
        '</div>'
      : '';
  return (
    '<div style="padding:0 20px 20px">' +
    '<div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px">' +
    '<div style="flex:1;min-width:140px;padding:10px;background:var(--bg-secondary);border-radius:6px;text-align:center"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">Total pendientes</div><div style="font-size:20px;font-weight:800;color:var(--text-primary)">' +
    nPending +
    '</div></div>' +
    '<div style="flex:1;min-width:140px;padding:10px;background:var(--bg-secondary);border-radius:6px;text-align:center"><div style="font-size:10px;color:var(--text-muted);text-transform:uppercase">Total ARS</div><div style="font-size:20px;font-weight:800;color:var(--text-primary)">$' +
    totalArs.toLocaleString('es-AR') +
    '</div></div>' +
    usdChip +
    '</div>' +
    '<div style="font-size:12px;color:var(--text-secondary);margin-bottom:10px">Se van a enviar por email + SharePoint las siguientes rendiciones aprobadas que a&uacute;n no fueron notificadas:</div>' +
    '<div style="max-height:40vh;overflow:auto;border:1px solid var(--border-subtle);border-radius:6px;margin-bottom:14px"><table style="width:100%;border-collapse:collapse;font-size:11px"><thead style="background:#0f172a;color:#fff"><tr><th style="padding:6px 8px;text-align:left;font-size:10px;text-transform:uppercase">Fecha</th><th style="padding:6px 8px;text-align:left;font-size:10px;text-transform:uppercase">Vendedor</th><th style="padding:6px 8px;text-align:left;font-size:10px;text-transform:uppercase">Descripci&oacute;n</th><th style="padding:6px 8px;text-align:right;font-size:10px;text-transform:uppercase">Importe</th></tr></thead><tbody>' +
    rowsHtml +
    '</tbody></table></div>' +
    truncNote +
    '<div style="display:flex;gap:10px;justify-content:flex-end">' +
    '<button onclick="document.getElementById(\'disparador-manual-modal\').remove()" style="padding:10px 16px;background:var(--bg-secondary);color:var(--text-primary);border:1px solid var(--border-subtle);border-radius:6px;font-weight:700;cursor:pointer">Cancelar</button>' +
    '<button id="disparador-confirm-btn" onclick="confirmDispararManual(' +
    nPending +
    ')" style="padding:10px 20px;background:#7c3aed;color:#fff;border:none;border-radius:6px;font-weight:800;cursor:pointer">Confirmar y disparar</button>' +
    '</div></div>'
  );
}

window.confirmDispararManual = async function (nPending) {
  const btn = document.getElementById('disparador-confirm-btn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Disparando...';
    btn.style.opacity = '0.6';
  }
  try {
    const region = 'southamerica-east1';
    const fbAny = /** @type {any} */ (firebase);
    const auth = fbAny.auth && fbAny.auth();
    if (auth && auth.currentUser && typeof auth.currentUser.getIdToken === 'function') {
      await auth.currentUser.getIdToken(true);
    }
    const callable = firebase
      .app()
      .functions(region)
      .httpsCallable('triggerRendicionesEmailManual');
    const resp = await callable({});
    const data = (resp && resp.data) || {};
    const body = document.getElementById('disparador-manual-body');
    if (body) body.innerHTML = _dispSuccessHtml(nPending, data.workflowUrl);
  } catch (e) {
    console.error('[disparador] confirm fail', e);
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Confirmar y disparar';
      btn.style.opacity = '1';
    }
    const body = document.getElementById('disparador-manual-body');
    if (body) body.innerHTML = _dispErrorHtml(e);
  }
};

function _dispSuccessHtml(nPending, workflowUrl) {
  const url = workflowUrl || 'https://github.com/shimano-arg/app-vendedores/actions';
  return (
    '<div style="padding:40px 20px;text-align:center">' +
    '<div style="font-size:48px;margin-bottom:12px">&#128640;</div>' +
    '<div style="font-size:16px;font-weight:800;color:var(--color-success);margin-bottom:6px">Workflow disparado</div>' +
    '<div style="font-size:12px;color:var(--text-secondary);line-height:1.6;margin-bottom:14px">Se est&aacute;n procesando ' +
    nPending +
    ' rendiciones. El email llega en <b>1-3 minutos</b> a mariano.erbino@shimano.com.ar + diego.valsi@shimano.uy.<br>SharePoint se actualiza autom&aacute;ticamente despu&eacute;s via Power Automate.</div>' +
    '<a href="' +
    escapeAttr(url) +
    '" target="_blank" style="display:inline-block;padding:8px 16px;background:#0d9488;color:#fff;border-radius:6px;text-decoration:none;font-weight:700;font-size:12px">Ver ejecuci&oacute;n en GitHub Actions &rarr;</a>' +
    '<div style="margin-top:14px"><button onclick="document.getElementById(\'disparador-manual-modal\').remove()" style="padding:8px 14px;background:transparent;color:var(--text-primary);border:1px solid var(--border-subtle);border-radius:6px;cursor:pointer;font-weight:700">Cerrar</button></div>' +
    '</div>'
  );
}

function _dispErrorHtml(e) {
  const errCode = e && e.code;
  const errMsg = (e && e.message) || String(e);
  let hint = '';
  if (errCode === 'failed-precondition' && /GITHUB_DISPATCH_TOKEN/i.test(errMsg)) {
    hint =
      '<div style="margin-top:10px;padding:10px;background:var(--color-warning-bg);border-radius:6px;font-size:11px;color:#78350f;text-align:left"><b>Setup pendiente:</b> hay que crear un Personal Access Token de GitHub con permiso <code>Actions: Write</code> y guardarlo en Secret Manager como <code>GITHUB_DISPATCH_TOKEN</code>.<br><br>Mientras tanto pod&eacute;s disparar manualmente desde:<br><a href="https://github.com/shimano-arg/app-vendedores/actions/workflows/send-rendiciones-email.yml" target="_blank" style="color:#7c3aed;font-weight:700">github.com/.../send-rendiciones-email</a> &rarr; bot&oacute;n <b>Run workflow</b></div>';
  }
  return (
    '<div style="padding:20px">' +
    '<div style="padding:14px;background:#fef2f2;border:1px solid #fca5a5;border-radius:6px;color:#7f1d1d;margin-bottom:10px"><b>Error al disparar:</b><br>' +
    escapeHtml(errMsg) +
    hint +
    '</div>' +
    '<button onclick="openDisparadorManualModal()" style="padding:8px 14px;background:var(--bg-secondary);color:var(--text-primary);border:1px solid var(--border-subtle);border-radius:6px;cursor:pointer;font-weight:700">Reintentar</button>' +
    '</div>'
  );
}

function _dispModalShellHtml() {
  return (
    '<div style="background:var(--bg-elevated);border-radius:12px;padding:24px;max-width:720px;width:100%;max-height:90vh;overflow:auto;box-shadow:0 20px 60px rgba(0,0,0,.4)">' +
    '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">' +
    '<div><div style="font-size:18px;font-weight:800;color:var(--text-primary)">Disparador Manual</div>' +
    '<div style="font-size:11px;color:var(--text-muted);margin-top:2px">Enviar por email + SharePoint las rendiciones aprobadas a&uacute;n no notificadas</div></div>' +
    '<button onclick="document.getElementById(\'disparador-manual-modal\').remove()" style="background:transparent;border:1px solid var(--border-subtle);border-radius:6px;padding:6px 12px;cursor:pointer;font-weight:700">Cerrar</button>' +
    '</div>' +
    '<div id="disparador-manual-body" style="padding:20px;text-align:center;color:var(--text-muted)">' +
    '<div style="display:inline-block;width:24px;height:24px;border:3px solid #7c3aed;border-top-color:transparent;border-radius:50%;animation:spin 0.8s linear infinite;margin-bottom:10px"></div>' +
    '<div>Cargando rendiciones pendientes de env&iacute;o...</div>' +
    '<style>@keyframes spin{to{transform:rotate(360deg)}}</style>' +
    '</div>' +
    '</div>'
  );
}

// Funciones llamadas desde fuera del bloque rendiciones:
// - ensureRendicionesListener: init global post-login (línea ~12035, ~18610 pre-E2.e).
// - openRendicionDetail: notif render en notifItemHtml (línea ~14228 pre-E2.e).
// Otras funciones ya usan window.foo = function... verbatim (13 handlers).
window.ensureRendicionesListener = ensureRendicionesListener;
window.openRendicionDetail = window.openRendicionDetail || openRendicionDetail;
// E6 hotfix 2: renders + listener llamados desde setTab('rend') + oninput inline L8224+.
window.renderMisRendiciones = renderMisRendiciones;
window.ensureTodasRendicionesListener = ensureTodasRendicionesListener;
window.renderTodasRendiciones = renderTodasRendiciones;
window.renderDisparadorManualBtn = renderDisparadorManualBtn;
