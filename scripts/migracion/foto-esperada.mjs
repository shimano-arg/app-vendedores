// Misma regla que src/shared/cartera/foto.ts, para usarla sin compilar.
export const fotoEsperada = (ahora) =>
  new Date(ahora.getTime() - 7 * 3_600_000).toISOString().slice(0, 10);
