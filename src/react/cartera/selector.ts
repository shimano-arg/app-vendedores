/**
 * Decide si Cartera abre la pantalla nueva (React) o la vieja, y vuelve a la
 * vieja ante cualquier falla. Vive en el chunk `cartera-vendor`, sin React.
 *
 * La pantalla nueva ocupa el lugar del contenido del modal. Los nodos viejos se
 * guardan aparte porque usan los mismos ids, y se reponen si hay que volver.
 */
import { VENDEDORES } from '../../shared/cartera/vista';
import { prendidoPara } from '../../shared/interruptores';
import { type DatosCartera, datosApi, datosFirestore } from './datos';

/** Lo que decidieron los interruptores para este usuario. */
interface Decision {
  react: boolean;
  api: boolean;
  minima: unknown;
}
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
/** Cuándo se leyeron del servidor por última vez. La app los lee al entrar. */
let ultimaLectura = performance.timeOrigin;
let decision: Decision | null = null;

/** Más que esto bajando la pantalla nueva y se abre la vieja. */
export const ESPERA_MAXIMA_MS = 6000;

/** Se decide una vez por sesión de usuario: las dos pantallas nunca se mezclan. */
let modo: 'sin_decidir' | 'nueva' | 'vieja' = 'sin_decidir';
let enCurso: Promise<void> | null = null;
let montada: Montada | null = null;
let aperturas = 0;
/** Cambia al cambiar el usuario: lo que quedó pendiente del anterior se descarta. */
let sesion = 0;

export function abrirCarteraReact(modal: HTMLElement, abrirVieja: AbrirVieja): Promise<void> {
  // Un segundo toque mientras se decide espera la misma respuesta.
  if (enCurso) return enCurso;
  const p = abrir(modal, abrirVieja).finally(() => {
    if (enCurso === p) enCurso = null;
  });
  enCurso = p;
  return p;
}

/** Cambió el usuario: no queda nada del anterior y se decide de nuevo. */
export function reiniciarCarteraReact() {
  sesion++;
  enCurso = null;
  reponerVieja();
  modo = 'sin_decidir';
}

async function abrir(modal: HTMLElement, abrirVieja: AbrirVieja): Promise<void> {
  if (montada) {
    dibujar(montada);
    if (leidosHaceMucho()) revisar(montada);
    return;
  }
  const uid = window.firebase?.auth?.().currentUser?.uid;
  const caja = modal.querySelector('.modal-box');
  if (modo === 'vieja' || !uid || !caja) return abrirVieja();
  // Se decide con lo último que se supo, sin esperar. La lectura de los
  // interruptores va después: Firestore atiende de a una y demoraría los datos.
  decision = decisionGuardada(uid);
  if (!decision?.react) return abrirViejaYPreparar(uid, abrirVieja);

  const mia = sesion;
  try {
    const propio = window.userRole === 'vendedor' ? (window.assignedVendor ?? null) : undefined;
    const datos = crearDatos(uid);
    // Los datos se piden ya, mientras carga React. Si fallan, lo informa la pantalla.
    let pedido: Promise<unknown> = Promise.resolve();
    if (propio === undefined) pedido = datos.vendedores();
    else if (propio && VENDEDORES.has(propio)) pedido = datos.leer(propio);
    pedido = pedido.catch(() => {});
    const guardado = await reactGuardado();
    if (mia !== sesion) return;
    if (!guardado) return abrirViejaYPreparar(uid, abrirVieja);
    await conLimite(
      Promise.all([REACT, 'cartera-react'].map((c) => window.loadChunk?.(c))),
      ESPERA_MAXIMA_MS
    );
    if (mia !== sesion) return;
    const viejos = document.createDocumentFragment();
    viejos.append(...caja.childNodes);
    montada = { caja, viejos, datos, propio, abrirVieja };
    modo = 'nueva';
    const esta = montada;
    dibujar(esta);
    // Recién con los datos en la mano: antes les sacaría lugar.
    pedido.then(() => setTimeout(() => revisar(esta), 1000));
  } catch (e) {
    if (mia !== sesion) return;
    // Por si lo guardado estaba dañado: la próxima vez se baja de nuevo.
    caches.delete(REACT_CACHE).catch(() => {});
    return volverALaVieja(e, '', abrirVieja);
  }
}

/**
 * Abre la vieja, que es igual, y deja todo listo para que la próxima visita abra
 * la nueva si corresponde: la decisión anotada y React guardado. Nadie espera de más.
 */
async function abrirViejaYPreparar(uid: string, abrirVieja: AbrirVieja) {
  modo = 'vieja';
  await abrirVieja();
  leerInterruptores(uid)
    .then(async () => {
      if (decision?.react && !(await reactGuardado())) await fetch(REACT_URL);
    })
    .catch(() => {});
}

function dibujar(m: Montada) {
  const { __carteraReact } = window;
  if (!__carteraReact) throw new Error('falta la pantalla nueva');
  const falla = (e: unknown, vendedor: string) => {
    if (montada === m) volverALaVieja(e, vendedor, m.abrirVieja);
  };
  __carteraReact.mostrar(m.caja, {
    datos: m.datos,
    propio: m.propio,
    apertura: ++aperturas,
    onCerrar: () => m.caja.parentElement?.classList.remove('open'),
    onFalla: falla,
    // Fuera del dibujo de React: no se puede desmontar en el medio.
    onRotura: (e) => setTimeout(() => falla(e, '')),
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

const leidosHaceMucho = () => Date.now() - ultimaLectura >= REVISION_MS;

/** Solo la decisión de este usuario, no la lista de uid. */
const CLAVE_DECISION = 'cartera_react';

function decisionGuardada(uid: string): Decision | null {
  try {
    const d = JSON.parse(localStorage.getItem(CLAVE_DECISION) || 'null');
    return d?.uid === uid ? d : null;
  } catch {
    return null;
  }
}

/** Recién entrado alcanza la copia local, sin sumar una lectura: la app ya los pidió. */
async function leerInterruptores(uid: string): Promise<void> {
  const mia = sesion;
  const servidor = () => documento().get({ source: 'server' });
  const d = await (leidosHaceMucho()
    ? servidor()
    : documento().get({ source: 'cache' }).catch(servidor));
  if (mia !== sesion) return;
  if (!d.metadata.fromCache) ultimaLectura = Date.now();
  const flags = d.data();
  decision = {
    react: prendidoPara(flags?.cartera_react_enabled, uid),
    api: flags?.cartera_api_enabled === true,
    minima: flags?.cartera_foto_minima,
  };
  try {
    localStorage.setItem(CLAVE_DECISION, JSON.stringify({ uid, ...decision }));
  } catch {
    // Sin lugar o en modo privado: se abre la vieja.
  }
}

/** Con la nueva a la vista: si la apagaron, vuelve a la vieja en ese momento. */
function revisar(m: Montada) {
  if (montada !== m) return;
  const uid = window.firebase?.auth?.().currentUser?.uid;
  leerInterruptores(uid)
    .then(() => {
      if (montada !== m || decision?.react) return;
      reponerVieja();
      return m.abrirVieja();
    })
    .catch(() => {});
}

function crearDatos(uid: string): DatosCartera {
  if (!decision?.api) {
    return datosFirestore(window.fbDb, { uid, minima: () => decision?.minima });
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
