# Pre-push hook (R20 Frente B §8)

Barrera local contra bypass de política R20 §4:

- Prohíbe `SKIP_PREPUSH=1` (señal explícita de intento de salto de gate).
- Prohíbe force push a `main` sin `PUSH_FORCE_AUTH=1` (sólo rollback).

## Activación

```bash
git config core.hooksPath .husky
```

Desactivación transitoria (no recomendado):

```bash
git config --unset core.hooksPath
```

## Notas

- El hook es Bash. En Git for Windows corre vía MSYS; CMD puro no lo
  invoca pero tampoco lo bypassa (es el shell quien debe ejecutarlo).
- No depende del paquete `husky` para evitar sumar devDep. Si el repo
  adopta Husky formal, mover el archivo a `.husky/` oficial.
- CI tiene un workflow equivalente, `anti-admin-merge-detector.yml`,
  que detecta bypasses post-merge y alerta.
