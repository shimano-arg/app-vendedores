// ESLint flat config para @shimano/web (Next.js 16 + React 19).
// `next lint` esta DEPRECADO en Next 16: ahora se usa ESLint CLI directo
// con eslint-config-next 16, que exporta un flat config array.
// Ver: https://nextjs.org/docs/app/api-reference/config/eslint

import base, { BROWSER_GLOBALS, NODE_GLOBALS } from '../../eslint.config.base.mjs';
import nextConfig from 'eslint-config-next';

export default [
  // Base monorepo (ignores + JS/TS recommended).
  ...base,

  // Next.js (react/react-hooks/jsx-a11y/@next/next).
  ...nextConfig,

  // Overrides especificos web.
  {
    files: ['app/**/*.{ts,tsx}', '__tests__/**/*.{ts,tsx}'],
    languageOptions: {
      globals: {
        ...NODE_GLOBALS,
        ...BROWSER_GLOBALS,
        React: 'readonly',
      },
    },
    rules: {
      // En App Router no usamos <a> para rutas internas, pero mantenemos
      // warn para no romper el build inicial.
      '@next/next/no-html-link-for-pages': 'off',
      // El scaffold usa estilos inline por simplicidad.
      'react/no-unknown-property': 'off',
    },
  },

  // Ignores especificos web.
  {
    ignores: ['.next/**', 'next-env.d.ts', 'test-results/**', 'playwright-report/**'],
  },
];
