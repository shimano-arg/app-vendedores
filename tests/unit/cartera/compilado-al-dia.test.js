// functions/compilado se guarda en el repo: tiene que ser lo que sale de functions/src.
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import { compilarFunctions, FUNCTIONS_TS } from '../../../build.js';

const raiz = process.cwd();

it('functions/compilado está al día con functions/src (si falla: npm run build)', async () => {
  const salida = await compilarFunctions();
  expect(salida.map((f) => basename(f.path)).sort()).toEqual(
    readdirSync(join(raiz, 'functions/compilado')).sort()
  );
  for (const { path, text } of salida) {
    const guardado = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
    expect(guardado).toBe(text);
  }
});

it('todo functions/src de primer nivel se compila', () => {
  const fuentes = readdirSync(join(raiz, 'functions/src'))
    .filter((f) => f.endsWith('.ts'))
    .map((f) => f.slice(0, -3));
  expect(fuentes.sort()).toEqual([...FUNCTIONS_TS].sort());
});
