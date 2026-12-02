# R23 Frente C — Inventario SQL reconciliado (hashes + runner behavior)

**Fecha:** 2026-12-02
**Rama:** `r23/frente-c-pg-f8-ensayo-integral`
**Base:** `origin/main@4414a4bd`
**Path:** `modern/packages/db/migrations/`

## Reconciliación vs R22 (`R22_MIGRACIONES_SQL_INVENTARIO.md`)

R22 declaró **31 archivos SQL numerados** en el resumen pero el inventario de la tabla enumera **33 archivos**. La verificación directa confirma:

```powershell
Get-ChildItem *.sql | Measure-Object | Select-Object Count
# Count: 33
```

**Inconsistencia:** R22 doc §Resumen dice 31; tabla §Inventario completo lista 33. **R23 reconcilia a 33** (valor verificable en disco y en `git ls-tree origin/main packages/db/migrations/`). Los números 005–008, 034 y 037 son saltos documentados (005–008 particiones descartadas, 034 fx_rates no impl., 037 PRE-write checksum reemplazado por 038 POST-write).

## SHA256 por archivo

| # | Archivo | SHA256 | Bytes |
|---|---------|--------|-------|
| 001 | `001_init.sql` | `00A93989ED4EE0A5663C5315F41A036D84B71158387ED7C3B5304B02DA6CC13B` | 6098 |
| 002 | `002_seed_dev.sql` | `95F2F2D7B3B0F3C289DD7040D81744AC6A495CAA3B6DEA83977329855184DA89` | 1385 |
| 003 | `003_productos.sql` | `165BFC07E968319819ECFC281DCEDC0B9F4D46635466EAC30679020F6349B046` | 1476 |
| 004a | `004_f8_legacy_ids.sql` | `945E5BF914EF1044EE2DF0DA63C43BBBF9A0DBC5E00ACE8EA402F07973108ACB` | 1872 |
| 004b | `004_users.sql` | `FEACE4D11F328C2CA492BCF0F7ED0268B1CF307D07251A732E15A714AF8F19CB` | 7553 |
| 009 | `009_pedidos_r14.sql` | `2B447CFE77327AC9084096A20A2FF2E5B29E8678CE364E1E3535A049C4CC5073` | 1772 |
| 010 | `010_pedido_lineas_r14.sql` | `6C7B63A8093E8C091F6811FC74CDB5EA5F52816C0E3A4BDDB03210B2FA9F8C74` | 1614 |
| 011 | `011_stock_asignado.sql` | `0477FD04AF21268027EA1FAA6826CB7DE27AF1CB2090F1E66D7B35E801B2363E` | 1519 |
| 012 | `012_backorder.sql` | `CD8FA06A7CF68A83E39A2CD67FF1199DBD286C24768460BBB48C37CB08F47791` | 1346 |
| 013 | `013_waitlist.sql` | `D72AD3977DF4A90C536D5ACA4D9170D16C1375DE6406B6726A91125457A9CE52` | 2149 |
| 014 | `014_reparto.sql` | `37C51B9553DD0B83723C28115869CC915FE9A6E6FA5406EA7F8BE329DC501E5F` | 2042 |
| 015 | `015_buyer.sql` | `75E2656C938D3E366521AF79CE63D4E9F7A8BCCCBA1F1FDF0265F37EE6A8F76E` | 6425 |
| 016 | `016_forecast.sql` | `3673F0E32527D7F6E1877D0F5F8394BA6DC4D670C3817B5303EC2E66444E859F` | 6455 |
| 017 | `017_targets.sql` | `A2A50191E53F3A7F2D970B4F65A2D6BED6F504128D4FDD21F0807658E5B6C5A6` | 4526 |
| 018 | `018_planner_views.sql` | `367B3F962B420D32C7383116EF7B82F324E6D13277D6E267E596FD868697CACE` | 2842 |
| 019 | `019_seguimiento_comercial.sql` | `8BFFA280BD481B88D8ABC86BCA8A0AB6CB801B13438B01A99CEB2E3840B9C257` | 7980 |
| 020 | `020_notifications.sql` | `468A9DC7EA7E378CB04D790F57A167701C5304C6628D6FCA7744090DA64478AA` | 5164 |
| 021 | `021_geo_catalogo.sql` | `2E0492F4708EE8221E1AC1DC9714D7716077AFDBB6C7B5EB0E9116077E292ECA` | 10973 |
| 022 | `022_catalogo_jerarquia.sql` | `50F5BD7C427C2D48DE891C0C6DF8539C9E6DFDEF0B20A80D6FC74E65172FBFA4` | 6788 |
| 023 | `023_depositos.sql` | `41186E235BBACB306601F28FF1A9D56B785AF76DDEC2DDF5381EECBA0F4649FA` | 4535 |
| 024 | `024_facturas_nc_referencia.sql` | `A3B62A665DE6CE3AD67E7B8EE0AE3A6BC8475CB2ECB289A641F415DF7AEDEE66` | 3640 |
| 025 | `025_target_altas_normalize.sql` | `B8D692249077D2A15A2B0238629EC2998B132F84FB2F3FCAB2FBE92A550A5AFC` | 3549 |
| 026 | `026_sync_fields.sql` | `5A69DDFDBC788F03BA30258573884212351E949A9B3396C26A6D0FD5B6D00D91` | 7520 |
| 027 | `027_buyer_uq.sql` | `356C7CB23034CCFB5F9EACDCDFD5B3835429739375ED405F69E4D3D583455242` | 1756 |
| 028 | `028_updated_at_backfill.sql` | `5347AECFEAA7D262D6D46EEE4DC862BAD80E1994A974D0F5D61ECE792737B0D6` | 3329 |
| 029 | `029_indexes_v_planner.sql` | `891AE1EE38DFC96DA3F8919611532B34EF067061CCAC45C53DCDDFA420E00E76` | 3405 |
| 030 | `030_f8_quarantine.sql` | `C26E5D43825A7BACD90A4688424628362100E23F9E07D627526D5E7DC2A89195` | 8243 |
| 031 | `031_f8_before_images.sql` | `0BA4A7641678DC5CC675EE551AD9BC74AFC3695BA4B2385D9429AC6480D0AB51` | 4214 |
| 032 | `032_sap_outbox.sql` | `3364D28CF0A82A1F69427C6B2A6125CF94DF63B3D9951314DA5BDF4529AFEAE8` | 6239 |
| 033 | `033_f8_before_images_source.sql` | `D9DF1703D2A75888AF612D0912D2EAFC085EA433C0010850247FC55854C77B1C` | 2992 |
| 035 | `035_planner_positions.sql` | `9353CD67BC9BD2023C1951AD1C6FB4B244EB466EFA2FF9EAD4D035EB73FD1844` | 2994 |
| 036 | `036_pedido_lineas_fifo.sql` | `65FA0DA1A237CDED943F0C245F64044C637545EC93926DC5C92E07E7F43EBD45` | 2264 |
| 038 | `038_f8_before_images_post_write_checksum.sql` | `F470B0433F854DBEF70A22D6FFACB9715A2BFB0C6BFFE9A7ECC5F8000940AE59` | 9981 |

**Total:** 33 archivos SQL numerados. Total bytes: 155,660.

## Dos archivos con prefijo `004`

Ambos existen y se aplican en orden **lexicográfico** por el runner (`readdirSync.sort()`):

```
004_f8_legacy_ids.sql    (R18, aplicada primero — '_f' < '_u')
004_users.sql            (R14, aplicada segunda)
```

**Evidencia desde-cero:**

```
[migrate] applied 004_f8_legacy_ids.sql   (applied_at 16:20:59.067)
[migrate] applied 004_users.sql           (applied_at 16:20:59.172)
```

**Identificación por el runner:** nombre completo. El runner usa `name TEXT PRIMARY KEY` sobre tabla `_migrations`; dos archivos con prefijo `004_*` son tratados como entradas distintas — NO hay colisión. Si el nombre completo existe en `_migrations`, se salta; si no, se aplica.

## Migración 037 descartada — estado en disco

**No existe** archivo `037_*.sql` en disco ni en `origin/main`. R21 introdujo `037_f8_before_images_checksum.sql` en rama `r21/frente-b-sap-f8` y una fix `037_f8_before_images_row_checksum.sql` pero **jamás llegaron a `main`**. R22 Frente B (commit `b2e903cc`, PR #1582) reemplazó directamente ese diseño PRE-write por `038_f8_before_images_post_write_checksum.sql` (POST-write), sin pasar por `037`.

El salto `037` es intencional y documentado como registro histórico. No queda huérfano en disco.

## Runner behavior (verificado con tests R23 `r23-test-runner-behavior.mjs`)

### Esquema `_migrations`

```sql
CREATE TABLE _migrations (
  name TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

- **Sin columna `checksum`/`hash`**.
- **Identificación por nombre completo**: si `applied.has(file)` → skip.

### Consecuencias

1. **Dos archivos prefix 004**: sin colisión. Ambos aplican una vez cada uno.
2. **Drift histórico silencioso**: modificar una migración ya aplicada **no es detectado**. El runner la salta por nombre. **Riesgo documentado**: dev que edita una migration antigua puede desalinear el schema vivo vs los archivos SQL sin aviso.
3. **Orden determinístico**: `readdirSync().filter(.sql).sort()` — misma secuencia en toda plataforma.
4. **Transaccionalidad**: cada migración se envuelve en `BEGIN...COMMIT`; error → `ROLLBACK` y abort del proceso. **Verificado**: SELECT 1/0 dentro de una TX rollback → tabla temporal invisible post-rollback.

### Idempotencia verificada

```
Run 1: applied 33 migraciones (ver §SHA256).
Run 2: skip x33 (todas 'already applied').
```

Idempotencia 100%.

## Esquema `_migrations` sin checksum — Recomendación R23

Agregar en una futura migración `040_migrations_checksum.sql`:

```sql
ALTER TABLE _migrations ADD COLUMN checksum TEXT;
-- Backfill histórico desde SHA256 computado por el runner.
-- Nuevo path del runner: comparar hash del archivo vs checksum almacenado antes de aplicar.
```

No se toca en R23 (scope §12 restrictivo: "no modificar migraciones históricas aplicadas"). Queda escalado para próximo frente.

## Comparación con `schema_migrations` (si existiera)

El runner NO usa el nombre canónico `schema_migrations` (convención Rails/Phoenix). Usa `_migrations` (minimal, prefijo underscore). El query `SELECT * FROM schema_migrations` aborta con "relation does not exist" — es una característica del diseño, no un bug.

## Resumen

- 33 archivos SQL numerados en disco; 33 también en `origin/main`.
- SHA256 catalogados para auditoría.
- 2 archivos `004_*` ordenados lexicográficamente (`_f8_` antes de `_users`).
- Runner identifica por nombre completo (PK `_migrations.name`).
- Sin checksum ⇒ drift histórico silencioso (riesgo documentado, mitigación futura).
- Migración 037 descartada antes de `main`; salto numérico intencional.
- Idempotencia 100% (segunda corrida skipea todas).
- Transaccionalidad confirmada vía SELECT 1/0 en TX.
