// @ts-check
/**
 * Pantalla para que un administrador active la doble verificación. Chunk que se
 * carga solo cuando hace falta. El pedido del código al entrar está en
 * src/totp-firebase.js. La clave del QR vive solo en memoria: no se guarda ni
 * se registra.
 */

import { crearTotp } from '../totp-firebase.js';

export const TEXTO_CODIGO_CORTO =
  'Decíselo en persona o por teléfono a otro administrador. No lo mandes por mail ni por la app.';
const POSPUESTO = 'doble_verificacion_pospuesta';
const SESION_VIEJA = new Set([
  'CREDENTIAL_TOO_OLD_LOGIN_AGAIN',
  'auth/requires-recent-login',
  'TOKEN_EXPIRED',
  'auth/user-token-expired',
]);

const w = /** @type {any} */ (globalThis);

/** Textos de fallas conocidas; null si no la conocemos. @param {string} codigo */
function explicar(codigo) {
  if (codigo === 'INVALID_CODE') {
    return (
      'Ese código no es correcto o ya venció. Esperá el siguiente y probá de nuevo. ' +
      'Si sigue, revisá que el celular tenga la hora automática.'
    );
  }
  if (/too-many-requests|TOO_MANY_ATTEMPTS/.test(codigo)) {
    return 'Demasiados intentos. Esperá unos minutos y probá de nuevo.';
  }
  if (codigo === 'auth/network-request-failed') {
    return 'Sin internet. Verificá tu conexión y reintentá.';
  }
  return null;
}

/**
 * Pasos de la activación, sin nada de dibujo.
 * @param {{
 *   user: any, auth: any, totp: any,
 *   miEstado: () => Promise<{estado: string, codigo?: string}>,
 *   vista: { mostrar: (paso: string, datos?: any) => void, avisar: (texto: string) => void },
 * }} deps
 */
export function crearActivacion({ user, auth, totp, miEstado, vista }) {
  let sessionInfo = '';

  /** @param {unknown} e @param {boolean} [seQueda] deja el paso actual y solo avisa */
  function fallo(e, seQueda) {
    const codigo = String(/** @type {any} */ (e)?.code || 'desconocido');
    if (SESION_VIEJA.has(codigo)) {
      vista.mostrar('volver-a-entrar');
      return;
    }
    const texto = explicar(codigo);
    if (!texto) console.error('[2fa] activación', codigo);
    if (seQueda) {
      vista.avisar(texto || `No se pudo completar. Probá de nuevo. Código técnico: ${codigo}`);
    } else {
      vista.mostrar('error', { codigo });
    }
  }

  async function pedirClave() {
    try {
      const r = await totp.empezar(user);
      sessionInfo = r.sessionInfo;
      const app = encodeURIComponent('App Vendedores');
      vista.mostrar('qr', {
        clave: r.sharedSecretKey,
        url: `otpauth://totp/${app}:${encodeURIComponent(user.email || '')}?secret=${r.sharedSecretKey}&issuer=${app}`,
      });
    } catch (e) {
      fallo(e);
    }
  }

  async function abrir() {
    try {
      const { estado, codigo } = await miEstado();
      if (estado === 'aprobado') vista.mostrar('aprobado');
      else if (estado === 'falta_aprobar' && codigo) vista.mostrar('codigo', { codigo });
      else if (estado === 'falta_aprobar') vista.mostrar('entrar-con-celular');
      else {
        await user.reload();
        if (user.emailVerified) await pedirClave();
        else vista.mostrar('email', { email: user.email });
      }
    } catch (e) {
      fallo(e);
    }
  }

  return {
    abrir,

    async mandarMail() {
      try {
        auth.languageCode = 'es';
        await user.sendEmailVerification();
        vista.mostrar('email-enviado', { email: user.email });
      } catch (e) {
        fallo(e, true);
      }
    },

    async yaConfirme() {
      try {
        await user.reload();
        if (!user.emailVerified) {
          vista.avisar('Todavía no figura confirmado. Abrí el enlace del mail y volvé a probar.');
          return;
        }
        await user.getIdToken(true);
      } catch (e) {
        fallo(e, true);
        return;
      }
      await pedirClave();
    },

    /** @param {string} texto */
    async confirmar(texto) {
      const codigo = totp.limpiarCodigo(texto);
      if (!codigo) {
        vista.avisar('Tienen que ser 6 números.');
        return;
      }
      try {
        await totp.activar(user, sessionInfo, codigo);
      } catch (e) {
        fallo(e, true);
        return;
      }
      await abrir();
    },
  };
}

/** @param {string} estado @param {string|null} pospuesto @param {string} hoy */
export const hayQueAvisar = (estado, pospuesto, hoy) => estado !== 'aprobado' && pospuesto !== hoy;

// ─── Dibujo ─────────────────────────────────────────────────────────────────

const totp2fa = crearTotp();
w.totp2fa = totp2fa; // lo usa src/con-codigo.js

const usuario = () => w.firebase.auth().currentUser;

/** Que nada de esto quede a la vista de quien entre después. @param {string} uid @param {() => void} hacer */
function alCambiarDeUsuario(uid, hacer) {
  const dejar = w.firebase.auth().onAuthStateChanged((/** @type {any} */ u) => {
    if (u?.uid === uid) return;
    hacer();
    dejar();
  });
}
const pedirEstado = async () =>
  (await w.firebase.app().functions('southamerica-east1').httpsCallable('miEstado2faCF')({})).data;

/** @param {string} etiqueta @param {string} [texto] @param {string} [css] */
function el(etiqueta, texto, css) {
  const n = /** @type {any} */ (document.createElement(etiqueta));
  if (texto) n.textContent = texto;
  if (css) n.style.cssText = css;
  return n;
}
const parrafo = (/** @type {string} */ t) =>
  el('p', t, 'margin:0 0 12px;font-size:13.5px;line-height:1.5;color:#334155');
const CSS_BOTON =
  'padding:10px 16px;border:0;border-radius:10px;background:#0f172a;color:#fff;font-weight:600;cursor:pointer';
const CSS_BOTON_2 =
  'padding:10px 14px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;color:#0f172a;cursor:pointer';

/** Botón que se deshabilita mientras trabaja. @param {string} texto @param {() => any} accion */
function boton(texto, accion, css = CSS_BOTON) {
  const b = el('button', texto, css);
  b.type = 'button';
  b.onclick = async () => {
    b.disabled = true;
    try {
      await accion();
    } finally {
      b.disabled = false;
    }
  };
  return b;
}

function crearVentana() {
  document.getElementById('doble-verificacion')?.remove();
  const fondo = el(
    'div',
    '',
    'position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(15,23,42,.6)'
  );
  fondo.id = 'doble-verificacion';
  fondo.setAttribute('role', 'dialog');
  fondo.setAttribute('aria-modal', 'true');
  fondo.setAttribute('aria-label', 'Doble verificación');
  const caja = el(
    'div',
    '',
    'width:min(420px,100%);max-height:92vh;overflow:auto;box-sizing:border-box;background:#fff;color:#0f172a;border-radius:14px;padding:22px;box-shadow:0 20px 60px rgba(0,0,0,.3)'
  );
  const cuerpo = el('div');
  const aviso = el('p', '', 'min-height:18px;margin:10px 0;font-size:12.5px;color:#b91c1c');
  aviso.id = 'doble-verificacion-aviso';
  aviso.setAttribute('role', 'alert');
  caja.append(
    el('h2', 'Doble verificación', 'margin:0 0 12px;font-size:18px'),
    cuerpo,
    aviso,
    boton('Cerrar', () => fondo.remove(), CSS_BOTON_2)
  );
  fondo.append(caja);
  document.body.append(fondo);
  cuerpo.append(parrafo('Cargando...'));
  return { cuerpo, aviso, cerrar: () => fondo.remove() };
}

/** @param {any} cuerpo @param {{clave: string, url: string}} datos @param {any} pasos */
function dibujarQR(cuerpo, { clave, url }, pasos) {
  const qr = el('div', '', 'display:flex;justify-content:center;margin:0 0 12px;min-height:180px');
  const campo = el(
    'input',
    '',
    'width:100%;box-sizing:border-box;padding:12px;margin:0 0 12px;font-size:20px;letter-spacing:4px;text-align:center;border:1px solid #cbd5e1;border-radius:10px;color:#0f172a;background:#fff'
  );
  campo.id = 'doble-verificacion-codigo';
  campo.inputMode = 'numeric';
  campo.autocomplete = 'one-time-code';
  campo.maxLength = 9;
  campo.setAttribute('aria-label', 'Código de 6 números');
  const activar = boton('Activar', () => pasos.confirmar(campo.value));
  campo.onkeydown = (/** @type {KeyboardEvent} */ ev) => {
    if (ev.key === 'Enter') activar.click();
  };
  cuerpo.append(
    parrafo(
      '1. Instalá Google Authenticator en tu celular. 2. Tocá "+" y escaneá este código. 3. Escribí acá los 6 números que te muestra.'
    ),
    qr,
    parrafo('Si no podés escanearlo, elegí "Ingresar clave" y copiá esta:'),
    el(
      'code',
      clave,
      'display:block;margin:0 0 12px;padding:10px;border-radius:8px;background:#f1f5f9;word-break:break-all;user-select:all'
    ),
    campo,
    activar
  );
  Promise.resolve()
    .then(() => w.loadQRCodeLib())
    .then(() => new w.QRCode(qr, { text: url, width: 180, height: 180 }))
    .catch(() =>
      qr.replaceChildren(parrafo('No se pudo dibujar el código: usá la clave de abajo.'))
    );
}

w.abrirDobleVerificacion = async function abrirDobleVerificacion() {
  const user = usuario();
  if (!user) return;
  document.getElementById('doble-verificacion-cartel')?.remove();
  const { cuerpo, aviso, cerrar } = crearVentana();
  alCambiarDeUsuario(user.uid, cerrar);
  const salir = () =>
    boton('Salir y volver a entrar', async () => {
      cerrar();
      await w.firebase.auth().signOut();
    });
  /** @type {Record<string, (d: any) => void>} */
  const dibujos = {
    email: ({ email }) =>
      cuerpo.append(
        parrafo(`Primero hay que confirmar que ${email} es tu mail. Te mandamos un enlace.`),
        boton('Mandarme el mail', () => pasos.mandarMail())
      ),
    'email-enviado': ({ email }) =>
      cuerpo.append(
        parrafo(
          `Te mandamos un mail a ${email}. Abrí el enlace y después volvé acá. Revisá también el correo no deseado.`
        ),
        boton('Ya lo confirmé', () => pasos.yaConfirme())
      ),
    qr: (d) => dibujarQR(cuerpo, d, pasos),
    codigo: ({ codigo }) => {
      const numero = el(
        'div',
        codigo,
        'margin:0 0 12px;font-size:32px;font-weight:700;letter-spacing:6px;text-align:center'
      );
      numero.id = 'doble-verificacion-corto';
      cuerpo.append(
        parrafo(
          'Tu celular quedó activado. Falta que otro administrador lo apruebe con este código:'
        ),
        numero,
        parrafo(TEXTO_CODIGO_CORTO)
      );
    },
    'entrar-con-celular': () =>
      cuerpo.append(
        parrafo(
          'Tu celular ya está activado y falta que otro administrador lo apruebe. Para ver el código que tenés que decirle, salí y volvé a entrar con los 6 números del celular.'
        ),
        salir()
      ),
    aprobado: () => cuerpo.append(parrafo('Tu doble verificación está activada y aprobada.')),
    'volver-a-entrar': () =>
      cuerpo.append(
        parrafo(
          'Por seguridad, para este paso hay que haber entrado hace poco. Salí y volvé a entrar.'
        ),
        salir()
      ),
    error: ({ codigo }) =>
      cuerpo.append(
        parrafo(
          `No se pudo completar. Probá de nuevo en unos minutos; si sigue, avisá a Mariano. Código técnico: ${codigo}`
        )
      ),
  };
  const pasos = crearActivacion({
    user,
    auth: w.firebase.auth(),
    totp: totp2fa,
    miEstado: pedirEstado,
    vista: {
      mostrar(paso, datos) {
        aviso.textContent = '';
        cuerpo.replaceChildren();
        dibujos[paso](datos || {});
      },
      avisar(texto) {
        aviso.textContent = texto;
      },
    },
  });
  await pasos.abrir();
};

/** Cartel para el administrador que todavía no la tiene. Se puede posponer por el día. */
w.avisarDobleVerificacion = async function avisarDobleVerificacion() {
  const uid = usuario()?.uid;
  const hoy = new Date().toLocaleDateString('en-CA');
  let pospuesto = null;
  try {
    pospuesto = localStorage.getItem(POSPUESTO);
  } catch {
    // sin almacenamiento: se avisa igual
  }
  if (pospuesto === hoy || document.getElementById('doble-verificacion-cartel')) return;
  let estado;
  try {
    ({ estado } = await pedirEstado());
  } catch {
    return; // sin conexión o función todavía no publicada: no molesta
  }
  if (usuario()?.uid !== uid || !hayQueAvisar(estado, pospuesto, hoy)) return;
  const cartel = el(
    'div',
    '',
    'position:fixed;left:16px;right:16px;bottom:16px;z-index:900;max-width:460px;margin:0 auto;box-sizing:border-box;padding:14px 16px;border-radius:12px;background:#fff;color:#0f172a;box-shadow:0 12px 40px rgba(0,0,0,.28);border:1px solid #e2e8f0'
  );
  cartel.id = 'doble-verificacion-cartel';
  cartel.setAttribute('role', 'status');
  const botones = el('div', '', 'display:flex;gap:8px');
  botones.append(
    boton(estado === 'falta' ? 'Activar' : 'Ver mi código', () => w.abrirDobleVerificacion()),
    boton(
      'Hoy no',
      () => {
        cartel.remove();
        try {
          localStorage.setItem(POSPUESTO, hoy);
        } catch {
          // sin almacenamiento: vuelve a avisar en el próximo ingreso
        }
      },
      CSS_BOTON_2
    )
  );
  cartel.append(
    parrafo(
      estado === 'falta'
        ? 'Activá la doble verificación para proteger tu cuenta de administrador.'
        : 'Falta que otro administrador apruebe tu celular.'
    ),
    botones
  );
  document.body.append(cartel);
  alCambiarDeUsuario(uid, () => cartel.remove());
};
