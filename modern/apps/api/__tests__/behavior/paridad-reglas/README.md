# R24 P10.G — Tests diferenciales legacy vs modern

38 escenarios comerciales de R24 §9 corriendo contra la app Hono moderna
(fixture repos) y contrastados contra la auditoria legacy escrita
(`R24_AUDITORIA_REGLAS_BACKORDER.md` + `R24_MAQUINAS_ESTADO_COMERCIALES.md`).

## Correr

```bash
cd modern
pnpm --filter @shimano/api exec vitest run paridad-reglas --reporter=default
# o con JSON para generar la matriz:
pnpm --filter @shimano/api exec vitest run paridad-reglas --reporter=json > results.json
```

Precondicion: `pnpm install` + `pnpm --filter @shimano/shared build` +
`pnpm --filter @shimano/db build` al menos una vez.

## Estructura

- `_harness.ts` — PRNG mulberry32(42), TOKENS, resetAllRepos, snapshot
  normalizado, ESCENARIO_LOG.
- `01-core-pedidos-stock-bo.behavior.test.ts` — escenarios 1-15.
- `02-reparto-asig-waitlist.behavior.test.ts` — escenarios 16-25.
- `03-sap-facturacion.behavior.test.ts` — escenarios 26-33.
- `04-concurrencia-recovery-ttl.behavior.test.ts` — escenarios 34-38.

## Reporte y matriz

El reporte completo con matriz MATCH/MISMATCH/MISSING/NOT_VERIFIED y
hallazgos criticos vive fuera del repo por politica (Alcance CLAUDE.md:
no documentos operativos en el repo).

Ruta: `Desktop\RESPUESTAS\MODERNIZACION_MASTER\R24\R24_RESULTADOS_TESTS_DIFERENCIALES.md`

## Status (38 escenarios, main posterior a REC-03)

- 36 MATCH — incluye #36 (soft TTL 7d) y #37 (hard TTL 60d)
- 1 MISMATCH — #34 confirm concurrente duplica `reservado` en fixture-mode
- 1 NOT_VERIFIED — #10 cancelar confirmed, pendiente audit P10.B/C
- 0 PENDING_LEGACY_SANDBOX (no se usó emulator, comparación vs audit escrita)

La matriz se recalcula con cada ejecución; no se toman como válidos los
conteos del informe histórico de #1652 si cambió `main`. Los escenarios #36 y
#37 dejaron de ser MISSING al integrar REC-03. El #34 se conserva como mismatch
explícito y reproducible; REC-04 no lo corrige ni lo oculta.

## Restricciones respetadas

- SAP_ADAPTER_ENABLED=false (route sin `sapOutboxRepo` inyectado; outbox
  testeado de forma aislada).
- NO operaciones contra Firestore prod (solo Maps in-memory).
- NO datos reales (SKUs sintéticos `SKU-E{N}`).
- NO migraciones.
