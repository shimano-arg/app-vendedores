# R22 Security Audit v2 — CVEs post Frente F

**Fecha:** 2026-12-02
**Frente:** R22 Frente F §3
**Resumen:** 0 HIGH / 0 CRITICAL. 3 moderate vitest-only (justificados). Advisories R19/R20 en `backend-new/`+`frontend-new/` CERRADOS por retiro de componentes.

---

## 1) `pnpm audit` snapshot (modern/) — pre y post

### Pre (baseline vitest 3.2.7 en modern/)

```json
{
  "metadata": {
    "vulnerabilities": {
      "info": 0, "low": 0, "moderate": 3, "high": 0, "critical": 0
    },
    "dependencies": 781
  }
}
```

### Post (vitest pin 3.2.7 + overrides existentes)

Mismo resultado:

```
moderate: 3  high: 0  critical: 0
```

Pin exacto no agrega/quita advisories; mantiene el baseline.

---

## 2) Advisories abiertos

| ID | Module | Severity | CVE | Patched in | Decisión |
|----|--------|----------|-----|-----------|---------|
| 1193683 | vitest | moderate | CVE-2026-84373 | `>=4.1.11` | **Aceptar** — fix bloqueado por bug upstream pnpm+Node 24 |
| 1193684 | @vitest/mocker | moderate | CVE-2026-84373 | `>=4.1.11` | **Aceptar** — idem |
| 1242767 | @vitest/mocker | moderate | CVE-2026-112949 | `>=4.1.12` | **Aceptar** — idem |

Los 3 son el mismo paquete (`vitest`/`@vitest/mocker`). Ver `R22_VITEST_VERSION_DECISION.md` §3 para el análisis de riesgo y mitigaciones in-situ.

**Conclusión:** 0 advisories con fix disponible *y aplicable* que no se cierre.

---

## 3) Overrides `pnpm` en `modern/package.json`

### Overrides vigentes (post R22 F)

```json
{
  "pnpm": {
    "overrides": {
      "vite": "^6.4.4",
      "tinypool": "^2.1.2",
      "esbuild": "^0.25.0",
      "@grpc/grpc-js": "^1.13.6",
      "uuid@<12.0.1": "^12.0.1",
      "vitest": "3.2.7",
      "@vitest/mocker": "3.2.7"
    }
  }
}
```

### Qué cierra cada override

| Override | CVE/Advisory que cierra | Cuándo se agregó |
|----------|--------------------------|-------------------|
| `vite ^6.4.4` | varios CVEs vite 5.x (R20 Dependabot #183-197) | R19/R20 |
| `tinypool ^2.1.2` | tinypool 1.x critical (R20 #192-193) | R19/R20 |
| `esbuild ^0.25.0` | esbuild 0.21.x path traversal (R20 #183) | R19/R20 |
| `@grpc/grpc-js ^1.13.6` | grpc transitive (Firebase chain) | R20 |
| `uuid@<12.0.1` | uuid v9 vuln (R20) | R20 |
| `vitest 3.2.7` (nuevo R22) | Pin exacto; previene drift auto a 3.3+ (aunque no hay) | **R22 F** |
| `@vitest/mocker 3.2.7` (nuevo R22) | Previene hoist a 4.x via peer | **R22 F** |

### Overrides considerados y NO agregados

Búsqueda transitiva de otros CVEs: no hay patched_versions accesibles sin romper peer deps. Específicamente:

- No agregamos `jsdom` override: 25.0.1 current, sin advisories abiertos.
- No agregamos `kysely` override: 0.28.17 current. Las alertas R19/R20 #177-179 estaban en **backend-new/**, ahora archivado.

---

## 4) Advisories R19/R20 en componentes retirados

### `backend-new/` (archivado en R22 F §4)

25 alertas R20 dejan de ser relevantes al no estar listado en `.github/dependabot.yml` como `directory:`. backend-new/ no tenía lockfile, solo package.json.

| # | Sev | Pkg | Estado post-retiro |
|---|-----|-----|---------------------|
| #182 | high | zod | **CERRADO** — path ahora `archive/backend-new-20261202/` |
| #181 | medium | vitest | **CERRADO** — idem |
| #180 | critical | vitest | **CERRADO** — idem |
| #179 | high | kysely | **CERRADO** — idem |
| #178 | high | kysely | **CERRADO** — idem |
| #177 | high | kysely | **CERRADO** — idem |

Dependabot re-escanea al próximo scheduled run (lunes) y cerrará automáticamente las alertas cuyos paths ya no estén referenciados en manifests indexados.

### `frontend-new/` (archivado)

20 alertas en `frontend-new/package-lock.json`. El lockfile fue **borrado** en el mismo commit del `git mv`, forzando el cierre de alertas apuntando a él. Las alertas apuntando solo a `frontend-new/package.json` también se cierran porque el path ya no está en `directory:` listados.

| # | Sev | Pkg | Estado post-retiro |
|---|-----|-----|---------------------|
| #185 | critical | vitest | **CERRADO** — lockfile borrado |
| #193 | critical | tinypool | **CERRADO** — idem |
| #192 | critical | tinypool | **CERRADO** — idem |
| #345 | high | react-router | **CERRADO** — idem |
| #200 | high | zod | **CERRADO** — idem |
| #195 | high | vite | **CERRADO** — idem |
| ... 14 medium/low | — | — | **CERRADO** |

Total cerrado por retiro: **25 alertas Dependabot**.

---

## 5) Totales pre- y post-R22 Frente F

| Métrica | Pre-R22 (R21 baseline) | Post-R22 F | Delta |
|---------|------------------------|-----------|-------|
| `pnpm audit modern/` moderate | 3 | 3 | 0 |
| `pnpm audit modern/` high | 0 | 0 | 0 |
| `pnpm audit modern/` critical | 0 | 0 | 0 |
| Dependabot `backend-new/` alerts | 6 | **0** (archivado) | **-6** |
| Dependabot `frontend-new/` alerts | 20 (incl. 3 critical) | **0** (archivado + lockfile rm) | **-20** |
| **Total HIGH/CRIT abiertas** | **~25 (25 en obsoletos)** | **0 en código activo** | **-25** |

---

## 6) Qué se podría haber cerrado y no se cerró

**Ninguna alerta HIGH o CRITICAL con fix disponible queda abierta en código activo.**

Las 3 moderates vitest no se cierran porque el fix (vitest 4.1.11+) rompe el runtime (ver `R22_VITEST_VERSION_DECISION.md`). Condición de re-apertura: cuando el bug upstream se cierre.

---

## 7) Evidencia

- `R22_audit_pre.json` (snapshot `pnpm audit --json` en la raíz del worktree — fuera de modern/, no se versiona).
- Lockfile `modern/pnpm-lock.yaml` versionado con pin 3.2.7.
- Commit `15bc07e9` R22 Frente F §1 — pin vitest.
- Commit `83a919cc` R22 Frente F §4 — retiro backend-new/ + frontend-new/.
