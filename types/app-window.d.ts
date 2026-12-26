// Lo que las pantallas nuevas usan de la app vieja. Achicar esta lista es parte de la migración.
interface Window {
  userRole?: string | null;
  assignedVendor?: string | null;
  // biome-ignore lint/suspicious/noExplicitAny: SDK compat, sin tipos.
  firebase?: any;
  // biome-ignore lint/suspicious/noExplicitAny: SDK compat, sin tipos.
  fbDb?: any;
  Sentry?: { captureException?: (e: unknown, contexto?: unknown) => void };
  loadChunk?: (nombre: string) => Promise<void>;
  loadExcelJS?: () => Promise<void>;
  // biome-ignore lint/suspicious/noExplicitAny: se carga del CDN, sin tipos.
  ExcelJS?: any;
  openFichaCliente?: (id: unknown) => void;
  __carteraReact?: typeof import('../src/react/cartera/entrada').pantalla;
}
