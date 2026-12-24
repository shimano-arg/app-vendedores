// ESLint flat config para @shimano/api (Hono + Node 20).
// Extiende el base compartido del monorepo.

import base from '../../eslint.config.base.mjs';

export default [
  ...base,
  {
    files: ['src/**/*.{ts,tsx}', '__tests__/**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        // No activamos type-aware linting (requiere tsconfig con project refs)
        // hasta que todos los workspaces lo necesiten. Por ahora basta con sintactico.
        project: null,
      },
    },
  },
];
