// @ts-check
/**
 * Doble verificación con una app de códigos (TOTP) sobre firebase-auth-compat
 * 10.7.1, que no la trae. Google valida los códigos; acá solo se agrega la
 * pieza que la librería espera (`_process`, interna).
 *
 * Si cambia la versión de Firebase hay que repetir
 * `node tests/navegador/doble-verificacion.mjs`.
 */

const CODIGO_MALO =
  'Ese código no es correcto o ya venció. Esperá el siguiente y probá de nuevo. ' +
  'Si sigue, revisá que el celular tenga la hora automática.';

/** @param {string} code @param {string} message */
const error = (code, message) => Object.assign(new Error(message), { code });

/** 6 números, con o sin espacios; si no, null. @param {unknown} texto */
function limpiarCodigo(texto) {
  const c = String(texto ?? '').replace(/\s/g, '');
  return /^\d{6}$/.test(c) ? c : null;
}

/** @param {any} err */
const esPedidoDeCodigo = (err) => !!err && err.code === 'auth/multi-factor-auth-required';

/**
 * @param {any} auth instancia interna de Firebase Auth
 * @param {string} ruta
 * @param {any} cuerpo
 */
async function pedir(auth, ruta, cuerpo) {
  const emulador = auth.config?.emulator;
  const base = emulador
    ? `${emulador.url}identitytoolkit.googleapis.com`
    : 'https://identitytoolkit.googleapis.com';
  const clave = encodeURIComponent(
    /** @type {any} */ (globalThis).firebase.app().options.apiKey || ''
  );
  let r;
  try {
    r = await fetch(`${base}/v2/accounts/${ruta}?key=${clave}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
    });
  } catch {
    throw error('auth/network-request-failed', 'Sin internet. Verificá tu conexión y reintentá.');
  }
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) {
    // Google manda "CODIGO : detalle en inglés"; alcanza con el código.
    const codigo = String(datos.error?.message || 'ERROR_DESCONOCIDO').split(' : ')[0];
    throw error(codigo, codigo);
  }
  return datos;
}

/** Empieza la activación: devuelve la clave para el QR. @param {any} user */
async function empezar(user) {
  const idToken = await user.getIdToken(true);
  const r = await pedir(user.auth, 'mfaEnrollment:start', { idToken, totpEnrollmentInfo: {} });
  return {
    sharedSecretKey: r.totpSessionInfo.sharedSecretKey,
    sessionInfo: r.totpSessionInfo.sessionInfo,
  };
}

/**
 * Termina la activación con el primer código del celular.
 * @param {any} user
 * @param {string} sessionInfo
 * @param {string} codigo
 */
async function activar(user, sessionInfo, codigo) {
  await user.multiFactor.enroll(
    {
      factorId: 'totp',
      _process: (/** @type {any} */ auth, /** @type {any} */ sesion, /** @type {any} */ nombre) =>
        pedir(auth, 'mfaEnrollment:finalize', {
          idToken: sesion.credential,
          displayName: nombre,
          totpVerificationInfo: { sessionInfo, verificationCode: codigo },
        }),
    },
    'Celular'
  );
}

/** @param {any} resolver @param {string} codigo */
function entrarConCodigo(resolver, codigo) {
  const celular = resolver.hints.find((/** @type {any} */ h) => h.factorId === 'totp');
  if (!celular) {
    throw error('app/sin-celular', 'Esta cuenta no tiene un celular con códigos. Avisá a Mariano.');
  }
  return resolver.resolveSignIn({
    factorId: 'totp',
    _process: (/** @type {any} */ auth, /** @type {any} */ sesion) =>
      pedir(auth, 'mfaSignIn:finalize', {
        mfaPendingCredential: sesion.credential,
        mfaEnrollmentId: celular.uid,
        totpVerificationInfo: { verificationCode: codigo },
      }),
  });
}

/**
 * Ventana que pide el código. Deja reintentar sin repetir la contraseña.
 * @param {any} resolver
 * @returns {Promise<any|null>} la sesión, o null si la persona cancela
 */
function pedirCodigoEnPantalla(resolver) {
  return new Promise((resolve, reject) => {
    const fondo = document.createElement('div');
    fondo.setAttribute('role', 'dialog');
    fondo.setAttribute('aria-modal', 'true');
    fondo.setAttribute('aria-labelledby', 'totp-titulo');
    fondo.style.cssText =
      'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(15,23,42,.6)';
    fondo.innerHTML =
      '<form style="width:min(360px,100%);background:#fff;color:#0f172a;border-radius:14px;padding:22px;box-shadow:0 20px 60px rgba(0,0,0,.3);font-family:inherit">' +
      '<h2 id="totp-titulo" style="margin:0 0 8px;font-size:18px">Escribí el código de tu celular</h2>' +
      '<p style="margin:0 0 14px;font-size:13px;line-height:1.45;color:#475569">Abrí la app de códigos y copiá los 6 números de App Vendedores.</p>' +
      '<input id="totp-codigo" inputmode="numeric" autocomplete="one-time-code" maxlength="9" aria-label="Código de 6 números" aria-describedby="totp-error" style="width:100%;box-sizing:border-box;padding:12px;font-size:22px;letter-spacing:4px;text-align:center;border:1px solid #cbd5e1;border-radius:10px;color:#0f172a;background:#fff">' +
      '<p id="totp-error" role="alert" style="min-height:18px;margin:10px 0;font-size:12.5px;line-height:1.4;color:#b91c1c"></p>' +
      '<div style="display:flex;gap:8px;justify-content:flex-end">' +
      '<button id="totp-cancelar" type="button" style="padding:10px 14px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;color:#0f172a;cursor:pointer">Cancelar</button>' +
      '<button id="totp-entrar" type="submit" style="padding:10px 16px;border:0;border-radius:10px;background:#0f172a;color:#fff;font-weight:600;cursor:pointer">Entrar</button>' +
      '</div></form>';
    const buscar = (/** @type {string} */ id) =>
      /** @type {any} */ (fondo.querySelector(`#totp-${id}`));
    const [campo, aviso, boton] = [buscar('codigo'), buscar('error'), buscar('entrar')];
    const cerrar = (/** @type {() => void} */ seguir) => {
      fondo.remove();
      seguir();
    };
    const ocupado = (/** @type {boolean} */ si) => {
      campo.disabled = si;
      boton.disabled = si;
      boton.textContent = si ? 'Comprobando...' : 'Entrar';
    };
    const reintentar = (/** @type {string} */ texto) => {
      ocupado(false);
      aviso.textContent = texto;
      campo.value = '';
      campo.focus();
    };
    buscar('cancelar').onclick = () => cerrar(() => resolve(null));
    /** @type {any} */ (fondo.querySelector('form')).onsubmit = async (/** @type {Event} */ ev) => {
      ev.preventDefault();
      if (boton.disabled) return;
      const codigo = limpiarCodigo(campo.value);
      if (!codigo) {
        reintentar('Tienen que ser 6 números.');
        return;
      }
      aviso.textContent = '';
      ocupado(true);
      try {
        const sesion = await entrarConCodigo(resolver, codigo);
        cerrar(() => resolve(sesion));
      } catch (e) {
        const err = /** @type {any} */ (e);
        if (!fondo.isConnected) return; // canceló mientras se comprobaba
        if (err.code === 'INVALID_CODE') reintentar(CODIGO_MALO);
        else if (err.code === 'auth/network-request-failed') reintentar(err.message);
        else if (String(err.code).startsWith('TOO_MANY_ATTEMPTS')) {
          reintentar('Demasiados intentos. Esperá unos minutos y probá de nuevo.');
        } else {
          console.error('[2fa] ingreso', err.code);
          cerrar(() =>
            reject(
              err.code === 'app/sin-celular'
                ? err
                : error(
                    'app/codigo-vencido',
                    'Pasó mucho tiempo o algo falló. Empezá de nuevo con tu email y contraseña.'
                  )
            )
          );
        }
      }
    };
    document.body.appendChild(fondo);
    campo.focus();
  });
}

/** @param {{ pedirCodigo?: (resolver: any) => Promise<any|null> }} [deps] */
export function crearTotp({ pedirCodigo = pedirCodigoEnPantalla } = {}) {
  return {
    limpiarCodigo,
    esPedidoDeCodigo,
    empezar,
    activar,
    /**
     * Rodea cualquier forma de ingreso. Si Google pide el código, lo pide en
     * pantalla; si no, no cambia nada.
     * @param {() => Promise<any>} ingresar
     */
    async conCodigo(ingresar) {
      try {
        return await ingresar();
      } catch (e) {
        if (!esPedidoDeCodigo(e)) throw e;
        const sesion = await pedirCodigo(/** @type {any} */ (e).resolver);
        if (sesion) return sesion;
        throw error(
          'app/codigo-cancelado',
          'No entraste: falta el código de tu celular. Probá de nuevo.'
        );
      }
    },
  };
}

export function instalarTotp() {
  /** @type {any} */ (globalThis).totp2fa = crearTotp();
}
