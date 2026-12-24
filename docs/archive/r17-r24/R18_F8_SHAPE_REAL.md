# R18 F8 — shape real de documentos Firestore

Documenta el shape real observable desde el emulador (o fixture seed
equivalente). Validado por los tests en `__tests__/emulator-reader.test.ts`.

## Alcance

Restricción R18: **NO** acceder a Firestore productivo. Las conclusiones
abajo se derivan de dos fuentes:

1. `fixtures/firestore-seed/*.json`: seeds sintéticos (`CARD-9xxx`,
   `PED-SYN-xxx`, `VIS-SYN-xxx`) cargados por
   `loadFirestoreSeedFixtures()`.
2. R17 §10 F.9: nota previa de que `visits.photos[]` puede venir
   embedded O como subcolección.

## Hallazgos por colección

### `pedidos`

| Shape                           | Observado | Conclusión                                      |
|----------------------------------|-----------|-------------------------------------------------|
| `lines[]` embedded en el doc     | Sí        | Aceptar: transformer lee `doc.lines`.            |
| subcolección `pedidos/{id}/lines`| Sí        | Aceptar: transformer debe leer con `listSubcollections()`. |

**Acción:** el transformer de `pedidos` ya debe soportar **ambos**
shapes. Si `doc.lines` existe → usar ese array. Si no existe →
`reader.listSubcollections(docPath, 'lines')`. No asumir uno de los dos
sin verificar primero (R17 §10 reiterado).

### `visits`

| Shape                             | Observado | Conclusión                                      |
|------------------------------------|-----------|-------------------------------------------------|
| `photos[]` embedded en el doc      | Sí        | Shape antiguo, aún presente.                    |
| subcolección `visits/{id}/photos`  | Sí        | Shape nuevo.                                    |

Mismo patrón que `pedidos`: transformer debe aceptar ambos.

### Colecciones planas (sin subcolecciones conocidas)

- `clientes`
- `vendedores`
- `productos`
- `stock_snapshots`
- `client_buyer_stats` (contiene `window_months[]`, `top_sku[]`,
  `top_categoria[]` como arrays embebidos — **no** subcolecciones).
- `forecast_run` (contiene `subfamilias[]` + `point[]` como arrays
  embebidos).
- `forecast_config`
- `targets`
- `target_altas`
- `tasks`
- `notifications`

Para estas 11 colecciones, el reader solo necesita `listCollection()`.

## Reconciliación

Cuando Reemplaza al stub R17, todo lo que `firestore-reader-emulator`
devuelve pasa por el transformer. Cada registro que no se pueda
procesar (zod_invalid, fk_missing, dedup_loser, unknown_shape) va a
`migration_quarantine` con `reason_code` categorizado — **no** se
descarta silenciosamente (R17 §10 y R18 §8).

## Tests que cubren el shape

- `emulator-reader.test.ts > reader lista subcoleccion visits/{id}/photos (shape nuevo)`
- `emulator-reader.test.ts > reader devuelve photos[] embedded en el doc (shape viejo)`
- `emulator-reader.test.ts > pedidos shape mezclado: subcollection + embedded coexisten`
