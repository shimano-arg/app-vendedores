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
};

export default nextConfig;
