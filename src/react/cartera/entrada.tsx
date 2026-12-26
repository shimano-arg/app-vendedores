/** Chunk `cartera-react`: monta la pantalla. Quién y cuándo la abre está en selector.ts. */
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { PantallaCartera, type PropsCartera } from './PantallaCartera';

export type PropsMontaje = PropsCartera & {
  /** La pantalla se rompió al dibujar. */
  onRotura(e: unknown): void;
};

let raiz: Root | null = null;

export const pantalla = {
  mostrar(contenedor: Element, { onRotura, ...props }: PropsMontaje) {
    raiz ??= createRoot(contenedor, { onUncaughtError: onRotura });
    const actual = raiz;
    flushSync(() => actual.render(<PantallaCartera {...props} />));
  },
  sacar() {
    raiz?.unmount();
    raiz = null;
  },
};

window.__carteraReact = pantalla;
