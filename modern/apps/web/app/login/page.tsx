/**
 * R17 Frente E — Pagina /login minima.
 *
 * Esta pantalla es un *placeholder* del scaffold. El flow real post-R17
 * incluira firebase-admin en /api/session para setear la cookie HttpOnly
 * `sv_token`. Aqui exponemos un stub para que:
 *  - El middleware tenga destino cuando falte token.
 *  - E2E browser tests autentiquen con cookie seteada en el context.
 *
 * NO procesa credenciales ni habla con Firebase client SDK (R10 §9:
 * zero cloud deps sin autorizacion explicita).
 */

export const dynamic = 'force-dynamic';

type Search = Record<string, string | string[] | undefined>;

export default async function LoginPage({
  searchParams,
}: {
  readonly searchParams?: Promise<Search>;
}) {
  const sp = (await searchParams) ?? {};
  const next = typeof sp.next === 'string' ? sp.next : '/';
  return (
    <section
      style={{
        padding: '2rem',
        maxWidth: 480,
        margin: '3rem auto',
        border: '1px solid #ddd',
      }}
    >
      <h1 style={{ margin: 0, fontSize: '1.4rem' }}>Iniciar sesion</h1>
      <p style={{ color: '#666', margin: '0.75rem 0' }}>
        Requiere cuenta Shimano. Al autenticar, la sesion queda en una cookie
        HttpOnly (<code>sv_token</code>) que gatea las rutas internas.
      </p>
      <p style={{ color: '#888', fontSize: 14 }}>
        Volveras a: <code>{next}</code>
      </p>
      <form
        action="/api/session"
        method="post"
        style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}
      >
        <label>
          Email
          <input
            type="email"
            name="email"
            required
            autoComplete="username"
            style={{ display: 'block', padding: '0.5rem', width: '100%', minHeight: 44 }}
          />
        </label>
        <input type="hidden" name="next" value={next} />
        <button
          type="submit"
          style={{
            padding: '0.5rem 1rem',
            minHeight: 44,
            background: '#111',
            color: '#fff',
            border: 0,
            cursor: 'pointer',
          }}
        >
          Continuar
        </button>
      </form>
    </section>
  );
}
