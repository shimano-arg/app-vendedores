/** @type {import('next').NextConfig} */
const nextConfig = {
  // Habilita output "standalone" para Docker multi-stage.
  // Next copia solo los archivos necesarios a .next/standalone/,
  // reduciendo la imagen final a ~150 MB (vs ~700 MB con node_modules).
  // Activar solo via env NEXT_STANDALONE=1 (el build local en Windows sin
  // Developer Mode falla con EPERM al crear symlinks).
  output: process.env.NEXT_STANDALONE === '1' ? 'standalone' : undefined,

  reactStrictMode: true,

  experimental: {
    // Server Components y async transitions.
    // typedRoutes y optimizePackageImports vienen por default en Next 16.
  },

  // R20: transpilar @shimano/shared para que Next.js resuelva su
  // dependencia transitiva de zod al bundlear. Sin esto, el build
  // falla "Can't resolve 'zod'" porque pnpm no hoistea zod al root.
  transpilePackages: ['@shimano/shared'],

  env: {
    NEXT_PUBLIC_APP_ENV: process.env.NEXT_PUBLIC_APP_ENV ?? 'dev',
  },

  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
        ],
      },
    ];
  },

  // R18 §11 — /catalog es dedup de /productos (misma data source).
  // Preservar links entrantes con redirect 308 permanent.
  async redirects() {
    return [
      {
        source: '/catalog',
        destination: '/productos',
        permanent: true,
      },
      {
        source: '/catalog/:sku',
        destination: '/productos/:sku',
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
