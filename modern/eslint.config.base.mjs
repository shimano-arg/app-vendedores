// Base ESLint flat config compartido para apps/* y packages/*.
// ESLint 9 + typescript-eslint 8. Reglas minimas, no opinionadas:
// solo recommended + typescript-eslint recommended.
//
// Cada workspace extiende este base en su propio eslint.config.mjs.
// NOTA: no importamos `globals` para evitar depender de que este hoisted.
// Declaramos solo los globals estrictamente necesarios inline.

import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const NODE_GLOBALS = {
  process: 'readonly',
  console: 'readonly',
  Buffer: 'readonly',
  __dirname: 'readonly',
  __filename: 'readonly',
  module: 'readonly',
  require: 'readonly',
  global: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  setImmediate: 'readonly',
  queueMicrotask: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  fetch: 'readonly',
  crypto: 'readonly',
  structuredClone: 'readonly',
  AbortController: 'readonly',
  AbortSignal: 'readonly',
};

const BROWSER_GLOBALS = {
  window: 'readonly',
  document: 'readonly',
  navigator: 'readonly',
  localStorage: 'readonly',
  sessionStorage: 'readonly',
  HTMLElement: 'readonly',
  HTMLInputElement: 'readonly',
  Element: 'readonly',
  Event: 'readonly',
  MouseEvent: 'readonly',
  KeyboardEvent: 'readonly',
};

/** @type {import('eslint').Linter.Config[]} */
export default [
  // Ignores globales.
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.next/**',
      '**/out/**',
      '**/coverage/**',
      '**/test-results/**',
      '**/playwright-report/**',
      '**/next-env.d.ts',
      '**/*.tsbuildinfo',
    ],
  },

  // JS base recommended.
  js.configs.recommended,

  // TypeScript recommended.
  ...tseslint.configs.recommended,

  // Overrides generales TS/TSX.
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...NODE_GLOBALS,
      },
    },
    rules: {
      // Scaffold permisivo: no bloqueamos por unused vars con prefijo _.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      // Preferencias de estilo basicas.
      '@typescript-eslint/consistent-type-imports': [
        'warn',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      // Permitimos any en scaffold inicial, pero warn para rastreo.
      '@typescript-eslint/no-explicit-any': 'warn',
      // no-console warn: queremos ver donde quedan prints antes de pino.
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },

  // Tests: menos estricto (any OK, console OK).
  {
    files: ['**/__tests__/**', '**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'no-console': 'off',
    },
    languageOptions: {
      globals: {
        ...NODE_GLOBALS,
        ...BROWSER_GLOBALS,
      },
    },
  },
];

// Re-exportamos los sets de globals por si un workspace los necesita (ej. web).
export { NODE_GLOBALS, BROWSER_GLOBALS };
