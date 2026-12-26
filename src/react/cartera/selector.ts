/**
 * Decide si Cartera abre la pantalla nueva (React) o la vieja, y vuelve a la
 * vieja ante cualquier falla. Vive en el chunk `cartera-vendor`, sin React.
 *
 * La pantalla nueva ocupa el lugar del contenido del modal. Los nodos viejos se
 * guardan aparte porque usan los mismos ids, y se reponen si hay que volver.
 */
import { prendidoPara } from '../../shared/interruptores';
import { type DatosCartera, datosApi, datosFirestore } from './datos';

type Interruptores = Record<string, unknown> | undefined;
type AbrirVieja = (vendedor?: string) => Promise<void> | void;
interface Montada {
  caja: Element;
  viejos: DocumentFragment;
  datos: DatosCartera;
  propio: string | null | undefined;
  abrirVieja: AbrirVieja;
}

/** Archivo y cache de React: los mismos de sw.js. */
const REACT = 'react-19-3-1';
const REACT_CACHE = 'shimano-react-19-3-1';
const REACT_URL = `./chunks/${REACT}.js`;

/** Con la app abierta mucho tiempo, cada cuánto se relee si la apagaron. */
const REVISION_MS = 10 * 60_000;
/** Al entrar, la app lee los interruptores. */
let ultimaRevision = Date.now();

/** Más que esto bajando la pantalla nueva y se abre la vieja. */
export const ESPERA_MAXIMA_MS = 6000;

/** Se decide una vez por carga de la página: las dos pantallas nunca se mezclan. */
let modo: 'sin_decidir' | 'nueva' | 'vieja' = 'sin_decidir';
let enCurso: Promise<void> | null = null;
let montada: Montada | null = null;
let aperturas = 0;

export function abrirCarteraReact(modal: HTMLElement, abrirVieja: AbrirVieja): Promise<void> {
  // Un segundo toque mientras se decide espera la misma respuesta.
  enCurso ??= abrir(modal, abrirVieja).finally(() => {
    enCurso = null;
  });
  return enCurso;
}

async function abrir(modal: HTMLElement, abrirVieja: AbrirVieja): Promise<void> {
  if (montada) {
    dibujar(montada);
    revisarApagado();
    return;
  }
  if (modo === 'vieja') return abrirVieja();
  const uid = window.firebase?.auth?.().currentUser?.uid;
  const flags = await leerInterruptores();
  const caja = modal.querySelector('.modal-box');
  if (!caja || !uid || !prendidoPara(flags?.cartera_react_enabled, uid)) {
    modo = 'vieja';
    return abrirVieja();
  }
  // La primera vez se abre la vieja, que es igual, y React se baja atrás: nadie
  // espera de más. Desde la próxima visita abre la nueva.
  if (!(await reactGuardado())) {
    modo = 'vieja';
    await abrirVieja();
    fetch(REACT_URL).catch(() => {});
    return;
  }
  try {
    const propio = window.userRole === 'vendedor' ? (window.assignedVendor ?? null) : undefined;
    const datos = crearDatos(flags, uid);
    // Los datos se piden ya, mientras baja React. Si fallan, lo informa la pantalla.
    (propio === undefined ? datos.vendedores() : datos.leer(propio || '-')).catch(() => {});
    await conLimite(
      Promise.all([REACT, 'cartera-react'].map((c) => window.loadChunk?.(c))),
      ESPERA_MAXIMA_MS
    );
    const viejos = document.createDocumentFragment();
    viejos.append(...caja.childNodes);
    montada = { caja, viejos, datos, propio, abrirVieja };
    modo = 'nueva';
    dibujar(montada);
  } catch (e) {
    return volverALaVieja(e, '', abrirVieja);
  }
}

function dibujar(m: Montada) {
  const { __carteraReact } = window;
  if (!__carteraReact) throw new Error('falta la pantalla nueva');
  __carteraReact.mostrar(m.caja, {
    datos: m.datos,
    propio: m.propio,
    apertura: ++aperturas,
    onCerrar: () => m.caja.parentElement?.classList.remove('open'),
    onFalla: (e, vendedor) => volverALaVieja(e, vendedor, m.abrirVieja),
    // Fuera del dibujo de React: no se puede desmontar en el medio.
    onRotura: (e) => setTimeout(() => volverALaVieja(e, '', m.abrirVieja)),
  });
}

function volverALaVieja(e: unknown, vendedor: string, abrirVieja: AbrirVieja) {
  reponerVieja();
  avisar(e);
  return abrirVieja(vendedor);
}

function reponerVieja() {
  modo = 'vieja';
  if (!montada) return;
  const { caja, viejos } = montada;
  montada = null;
  window.__carteraReact?.sacar();
  caja.replaceChildren(viejos);
}

/** A Sentry va solo el tipo de falla: el mensaje original podría nombrar a un cliente o vendedor. */
function avisar(e: unknown) {
  const { code, name } = (e ?? {}) as { code?: unknown; name?: unknown };
  const motivo = String(code ?? name ?? 'desconocido').slice(0, 60);
  try {
    window.Sentry?.captureException?.(new Error(`cartera-react: ${motivo}`), {
      tags: { feature: 'cartera-react', motivo },
    });
  } catch {
    // Avisar nunca puede impedir que se abra la pantalla vieja.
  }
}

const reactGuardado = () =>
  conLimite(
    caches.open(REACT_CACHE).then((c) => c.match(REACT_URL)),
    1000
  ).then(Boolean, () => false);

const documento = () => window.fbDb.doc('app_config/feature_flags');

/** La app ya los leyó al entrar: alcanza la copia local, sin demora ni lectura. */
async function leerInterruptores(): Promise<Interruptores> {
  const leer = async () => {
    const local = await documento()
      .get({ source: 'cache' })
      .catch(() => null);
    return (local?.exists ? local : await documento().get()).data();
  };
  return conLimite(leer(), 2000).catch(() => undefined);
}

/** Al reabrir la pantalla nueva: si la apagaron, vuelve a la vieja en ese momento. */
function revisarApagado() {
  if (Date.now() - ultimaRevision < REVISION_MS) return;
  ultimaRevision = Date.now();
  const m = montada;
  const uid = window.firebase?.auth?.().currentUser?.uid;
  documento()
    .get({ source: 'server' })
    .then((d: { data(): Interruptores }) => {
      if (!m || montada !== m || prendidoPara(d.data()?.cartera_react_enabled, uid)) return;
      reponerVieja();
      return m.abrirVieja();
    })
    .catch(() => {});
}

function crearDatos(flags: Interruptores, uid: string): DatosCartera {
  if (flags?.cartera_api_enabled !== true) {
    return datosFirestore(window.fbDb, { uid, minima: flags?.cartera_foto_minima });
  }
  const proyecto = window.firebase.app().options.projectId;
  return datosApi(`https://southamerica-east1-${proyecto}.cloudfunctions.net/api`, () =>
    window.firebase.auth().currentUser.getIdToken()
  );
}

function conLimite<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  const limite = new Promise<never>((_, rechazar) => {
    t = setTimeout(() => rechazar(Object.assign(new Error('demora'), { code: 'demora' })), ms);
  });
  return Promise.race([p, limite]).finally(() => clearTimeout(t));
}
