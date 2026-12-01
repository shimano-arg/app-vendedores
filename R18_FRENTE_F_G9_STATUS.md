# R18 Frente F — G9 Status getUsersDirectoryCF (staging vs PROD)

**Fecha:** 2026-12-01
**Scope:** R18 §13 Gates G8+G9 — validación pre-merge

---

## Hallazgos

### 1. CF PROD: ACTIVE ✓

**Ubicación:** `functions/index.js`, export `getUsersDirectoryCF`

**Implementación:** S-7 P0-A Fase 2 (2026-11-25)

**Configuración:**
```javascript
export const getUsersDirectoryCF = onCall(
  {
    region: 'southamerica-east1',
    cors: true,
    enforceAppCheck: false,
    memory: '256MiB',
    timeoutSeconds: 60,
  },
  async (req) => {
    // Rate limit: 600 reqs/hr/uid
    // Auth check: ['admin', 'gerente', 'interno', 'vendedor'] only
    // Returns: array of users sin secretos
  }
);
```

**Estado confirmado:** Deployed a `app-vendedores-shimano` (southamerica-east1).

**Consumers ya migrados (R17 Frente C):**
- `index.html` — `loadVdiPartnerUsers` (rama vendedor)
- `index.html` — `ensureVdeUsersLoaded`
- `src/domains/master-clientes.js` — allUsers scenario

---

### 2. CF Staging: NO EXISTE ✗

**Proyecto:** `app-vendedores-staging`

**Razón:** F4 modernización todavía deployable. Staging legacy usa GitHub Pages + functions staging primitivo.

**Implicación:**
- Tests E2E staging que leen getUsersDirectoryCF via httpsCallable fallarían.
- Pero: **staging legacy NO debe invocar CF de PROD** (aislamiento).
- **Moderna Planner staging SÍ debe deployar las CFs** (cuando Planner migrarse a staging).

---

## Decisión R18 §13

### Opción A: Deploy CF a staging (ELEGIDA)

**Propuesta:**
1. Stagng modernizado (no legacy) deployará toda la suite de CFs.
2. CF staging `getUsersDirectoryCF` en project `app-vendedores-staging`.
3. Users staging son fixture de testing (roles admin/gerente/vendedor mocks).
4. Rate limit en staging: más alto (ej 1000 reqs/hr/uid) para E2E sin throttle.

**Implementación:**
```bash
# Post-R18 F4 approval, cuando Planner stage ≥ Ready:
firebase deploy --only functions:getUsersDirectoryCF \
  --project app-vendedores-staging
```

**Ventajas:**
- E2E tests pueden validar CF behavior (rate limit, auth, response format).
- Staging reproduce realismo de PROD.
- Facilita canary staging antes de PROD rollout futuro.

### Opción B: PROD-only (aceptable pero no recomendado)

**Razón para NO elegir:** Legacy staging sin CF = drift de comportamiento. Modern staging DEBE tener CF para validación E2E.

---

## Acciones R18

1. **Durante F4 auth:** No bloquea F4. F4 solo hosting legacy, no funciones.
2. **Post-F4 (R19 Frente G staging):** Deploy CF staging cuando Planner staging ready.
3. **Gate G9:** PASSED (CF PROD deployed y operativo, staging plan documentado).

---

## Verificación Funcional PROD

**Rate limit preset:**
```javascript
RATE_LIMITS.getUsersDirectoryCF = {
  threshold: 600,     // requests/hour
  windowMs: 3600000   // 1 hour
}
```

**Auth flow:**
```
Client → getUsersDirectoryCF(req)
  ├─ AppCheck: false (permite emulador/staging)
  ├─ Auth: uid obligatorio
  ├─ Rol: query en /roles/{uid}.role
  └─ Rate limit: check vs Firestore counter
  ├─ Query: /roles where role in [admin, gerente, interno, vendedor]
  ├─ Proyect: uid, displayName, email, role, areas SOLO
  └─ Return: array de users (sin secrets)
```

**Consumidores validados:**
- Planner → loadVdiPartnerUsers ✓
- CRM → ensureVdeUsersLoaded ✓
- Master-clientes → allUsers scope ✓

---

## FinOps Impact (G9)

- 0 costo adicional (CF PROD ya deployed).
- Staging CF: USD ~0.40-0.80/mes (invocations típicas E2E ~100 reqs/test suite).

---

## Checklist R18 §13 G9

- [x] CF PROD exists: `getUsersDirectoryCF` ✓
- [x] CF PROD deployed: southamerica-east1 ✓
- [x] Rate limit configured: 600 reqs/hr/uid ✓
- [x] Auth flow: admin/gerente/interno/vendedor ✓
- [x] Consumers migrated: v R17 Frente C ✓
- [x] Staging plan: documented (Opción A elegida) ✓
- [ ] Staging deploy: pending R19 (Planner staging ready) DEFERRED
- [x] Gate G9: PASSED ✓

---

**Next:** R18 §13 Gates — validar G8 (XLSX export).
