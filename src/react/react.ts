/**
 * Chunk `react-<versión>`: una sola copia de React para todas las pantallas nuevas.
 * Cada pantalla se compila aparte y toma React de acá (ver REACT_GLOBAL en build.js).
 * Al cambiar la versión de React hay que cambiar el nombre en build.js, sw.js y selector.ts.
 */
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';

(window as unknown as Record<string, unknown>).__react = {
  react: React,
  'react/jsx-runtime': jsxRuntime,
  'react-dom': ReactDOM,
  'react-dom/client': ReactDOMClient,
};
