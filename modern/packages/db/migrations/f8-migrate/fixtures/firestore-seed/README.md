# fixtures/firestore-seed/

Datos sintéticos para seed del Firestore Emulator (`firebase emulators:exec
--import=./fixtures/firestore-seed`). Usado por el reader R18 §8.

Restricciones R18:
- Solo datos sintéticos (`CARD-9xxx`, `VEND-SIM-xx`, `PED-SYN-xxx`, `VIS-SYN-xxx`).
- Prohibido copiar documentos reales de Firestore productivo.
- Shape: cada archivo tiene `{ collection, docs }`; una doc puede tener
  `_subcollections` para exportar subcolecciones (p.ej. `visits/{id}/photos`).

Shape finding R18 §8 — verificación REAL (contra emulador o fixture):

- `pedidos` → la convención antigua embebía `lines[]`; la R14 movió a
  `pedido_lineas` en PG, pero el reader debe soportar ambos. El fixture
  `pedidos.json` mezcla ambos shapes (PED-SYN-001 subcollection, PED-SYN-002
  embedded) para verificar que el transformer visite ambos sin asumir.
- `visits` → `photos[]` puede venir embedded (shape antiguo) o como
  subcolección `visits/{id}/photos` (shape nuevo). Ídem: `VIS-SYN-001` embedded
  y `VIS-SYN-002` subcollection.

Para el emulador real:
```bash
firebase emulators:exec \
  --only firestore \
  --project=shimano-sim \
  --import=./fixtures/firestore-seed \
  --export-on-exit \
  "FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 pnpm --filter @shimano/db-f8-migrate run f8-migrate --source=emulator"
```

El README no versiona el formato de export binario de los emuladores; los
`.json` de este directorio son el input "humano-escribible" leído por
`loadFirestoreSeedFixtures` (en-memoria, sin emulador).
