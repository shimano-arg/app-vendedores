import type { Hono } from 'hono';

/**
 * Wrapper que normaliza app.request → Response (sin la union Promise<Response>)
 * y expone un json() tipado.
 */
export async function reqJson<T = unknown>(
  // biome-ignore lint/suspicious/noExplicitAny: Hono app factory
  app: Hono<any>,
  input: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const res = await app.request(input, init);
  const body = (await res.json()) as T;
  return { status: res.status, body };
}
