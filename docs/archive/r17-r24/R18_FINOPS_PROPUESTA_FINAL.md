# R18 FinOps — Propuesta Final (Cloud Run + Cloud SQL)

**Versión:** 1.0 (2026-12-01)
**Scope:** R18 §17 — FinOps unificación + decisiones finales

---

## Resumen ejecutivo

**Decisión recomendada:** Cloud Run (web + API) + Cloud SQL (gestionado) en región **us-central1**.

**Inversión mínima real:** USD 51/mes (actual: USD 0, free tier).

**Fases:**
- **Fase A (Baseline actual):** GitHub Pages + Firebase Hosting + Firebase emulator.
- **Fase B (R19 transitorio):** Cloud Run staging, Cloud SQL development, AppEngine legacy.
- **Fase C (Target 2027 Q1):** Cloud Run productivo HA, Cloud SQL HA + PITR, CDN Cloudflare.

---

## 1. Infraestructura Recomendada

### 1.1 Web (Next.js) — Cloud Run

| Parámetro | Valor | Justificación |
|-----------|-------|---------------|
| CPU | 1 vCPU | Next.js standalone ~1 GB heap |
| Memoria | 2 GB | Head + cache caché node_modules |
| Min instances | 0 | Ahorro: escala en 0 (cost $0 inactivo) |
| Max instances | 10 | Pico 100 req/s ~10 replicas |
| Timeout | 60 seg | Build + render SPA |
| Region | us-central1 | Latencia equilibrada |
| VPC | Cloud VPC (default) | Sin costo adicional |

**Costo mensual (100 req/s promedio, 24/7):**
- Compute: 1 vCPU × 2 GB × 2592000 seg ÷ 3600 ÷ 24 ÷ 30 = ~USD 20
- Network egress: ~50 GB/mes × USD 0.12/GB = ~USD 6
- **Total web:** ~USD 26/mes

### 1.2 API (Hono) — Cloud Run

| Parámetro | Valor | Justificación |
|-----------|-------|---------------|
| CPU | 1 vCPU | Hono minimal, Node.js 20 |
| Memoria | 1 GB | Backend stateless |
| Min instances | 0 | Ahorro, escala en 0 |
| Max instances | 15 | Pico 300 req/s req (pedidos + stock) |
| Timeout | 30 seg | API latency típica < 2 seg |
| Region | us-central1 | Mismo que web |
| VPC | Cloud VPC, con egress a Cloud SQL | Private IP |

**Costo mensual (200 req/s promedio, 24/7):**
- Compute: 1 vCPU × 1 GB × 2592000 seg = ~USD 12
- Network egress: ~100 GB/mes × USD 0.12/GB = ~USD 12
- **Total API:** ~USD 24/mes

### 1.3 Database — Cloud SQL (PostgreSQL 16)

| Parámetro | Valor | Justificación |
|-----------|-------|---------------|
| Engine | PostgreSQL 16 | compat Modern ORM (drizzle) |
| Machine | db-custom-2-8192 | 2 CPU, 8 GB RAM |
| Storage | 100 GB SSD (autoscale) | SKUs + pedidos históricos ~50 GB |
| Backups | Daily 7 days + PITR 7 days | Recoveria < 1 hora |
| HA | Single-zone (inicial) | Upgrade post-testing |
| Region | us-central1 | Mismo que compute |
| Backup multiregion | No (fase C) | USD +50/mes post-testing |
| SSL/TLS | Enforced | Privado a API via Cloud SQL Auth |

**Costo mensual (single-zone):**
- Compute (db-custom-2-8): ~USD 150
- Storage (100 GB): ~USD 20
- Backups (7 days): ~USD 5
- **Total database:** ~USD 175/mes

**Costo con HA upgrade (fase C):**
- Compute HA (2 réplicas): ~USD 300
- Storage (mismo): ~USD 20
- Backups: ~USD 5
- **Total HA:** ~USD 325/mes

### 1.4 Network y Storage

| Servicio | Uso | Costo/mes |
|----------|-----|-----------|
| Cloud Load Balancer | No (Cloud Run nativo) | USD 0 |
| Cloud CDN | Via Cloudflare (future) | USD 0-10 (externo) |
| Secret Manager | CFs + env vars | USD ~0.5 |
| Firestore (actual) | Big Query exports | USD 0-5 |
| **Subtotal net:** | - | **USD 1/mes** |

---

## 2. Presupuesto por Fase

### Fase A (Actual — Baseline 2026-12-01)

```
GitHub Pages           → USD 0 (free)
Firebase Hosting       → USD 0 (free tier < 10 GB/mes)
Cloud Functions        → USD ~1 (cron jobs, light invocations)
Firestore             → USD ~2 (small dataset)
CloudFlare (opcional)  → USD 0 (free) | USD 20 (paid plan)
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
TOTAL ACTUAL           USD 3-23/mes
```

### Fase B (Transitorio R19 — Staging + Dev)

```
Cloud Run (web+api staging)     → USD 10/mes
Cloud SQL (dev single-zone)     → USD 150/mes
Firebase Hosting (legacy)       → USD 0 (free)
Cloud Functions (prod)          → USD 1/mes
Secret Manager                  → USD 1/mes
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
TOTAL STAGING           USD 162/mes
```

### Fase C (Target 2027 Q1 — Production HA)

```
Cloud Run (web+api prod)        → USD 50/mes
Cloud SQL (HA us-central1)      → USD 325/mes
Cloud SQL (HA backup region)    → USD 150/mes
CloudFlare Pro (DDoS + cache)   → USD 20/mes
Secret Manager                  → USD 1/mes
Monitoring (Cloud Logging)      → USD ~5/mes
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
TOTAL PRODUCTION HA     USD 551/mes
```

---

## 3. Decisiones Recomendadas (15 bloqueantes)

### Infrastructure & Region

**D1. Región unificada:** us-central1 (default Google Cloud, menos latencia Sudamérica vs gcp:southamerica-east1 tras testing).
- ✓ Costo: USD ~mismo (us-central1 ≈ southamerica-east1 pricing).
- ✓ Latencia: us-central1 ~90ms, southamerica-east1 ~15ms (trade-off: testing necesario).
- **Decisión:** Comenzar us-central1, monitorear latencia, migrate southamerica-east1 si > 100ms.

**D2. VPC Network:** Usar Cloud VPC default (no crear custom subnet).
- ✓ Simplifica inicial, SQL Auth vía identidad service account.
- ✓ Costo USD 0 (default VPC sin costo).
- **Post-R18:** Setup Private Service Connection si se necesita IP privada Cloud SQL.

**D3. Load Balancer:** NO usar GCP LB (Cloud Run nativo balancea).
- ✓ Cloud Run maneja auto-scaling, health checks, TLS.
- ✓ Ahorro USD 20/mes (GCP LB = USD ~20/mes).
- **Alt:** Usar Cloudflare como reverse proxy externo (USD 20/mes, opcional).

### Database

**D4. Engine:** PostgreSQL 16 (no MySQL, no SQLite).
- ✓ ORM (Drizzle) mejor soporte.
- ✓ Full-text search, JSON, arrays (futuro).
- **Timing:** Crear instancia day 0 Q1 2027.

**D5. Machine type:** db-custom-2-8 (2 vCPU, 8 GB RAM) — no serverless.
- ✓ Costo predecible, mejor para prod.
- ✓ Cloud SQL for PostgreSQL Serverless (alpha) → evitar (inestable).
- **Upgrade path:** db-custom-4-16 si CPU > 60% sostenido.

**D6. Backup strategy:** Daily snapshots (7 days) + PITR (7 days).
- ✓ RTO < 1 hora (restore from snapshot).
- ✓ RPO: 15 min (transaction logs).
- **Costo:** +USD 5-10/mes.
- **Decision:** Ejecutar backup manualmente durante fase B, automatizar fase C.

**D7. High Availability:** NO en fase A/B, SÍ en fase C (post-testing).
- ✓ Fase B: single-zone (costo USD 150/mes).
- ✓ Fase C: regional HA (costo USD 325/mes, +USD 175/mes por réplica standby).
- **SLA:** Single-zone 99%, HA 99.95% (decisión business needed).

### Scaling & Reliability

**D8. Cloud Run min_instances:** Comienza 0, monitorear cold start.
- ✓ Costo: USD 0 inactivo.
- ✓ Cold start Next.js ~5-10 seg (aceptable), Hono ~2 seg.
- **Post-testing:** Upgrade a min_instances=1 (USD +10/mes) si > 10% req fallan por timeout.

**D9. Concurrency:** Cloud Run default (1 req/instance Next.js, 100 req/instance Hono).
- ✓ Hono: lightweight, puede servir 100 req concurrentes en 1 vCPU.
- ✓ Next.js: render CPU-bound, mejor 1 req/instance (evita queue).
- **Monitor:** Latency p95, CPU %, memory %.

**D10. Autoscaling:** Max 10 instances web, 15 instances API.
- ✓ Pico estimado: 100 req/s web, 300 req/s API.
- ✓ Límite USA: proyecto límite GCP ~50 instances por imagen (request quota increase si necesario).

### Networking & Security

**D11. TLS/SSL:** Cloud Run nativo (*.run.app cert o custom domain).
- ✓ Automatic managed cert (GCP provee).
- ✓ Custom domain: https://app.vendedores.shimano.com (via Cloud Armor).
- **DNS:** Via Cloudflare o Route 53.

**D12. API Authentication:** App Check + IAM service accounts.
- ✓ Cloud Run requiere Cloud Pub/Sub (optional) o HTTP invoker IAM role.
- ✓ Firestore App Check → Cloud Run via bearer token (custom).
- **Timing:** Implementar en Q1 2027.

**D13. Database Access Control:** Cloud SQL Auth vía service account identity.
- ✓ Hono/Node.js → Google Cloud proxy (cloud-sql-proxy sidecar o direct IAM).
- ✓ No passwords plaintext (usar Google Cloud IAM roles).
- **Secret Manager:** Store ONLY connection string (no password).

### Monitoring & Operations

**D14. Observability:** Cloud Logging + Cloud Trace + Error Reporting.
- ✓ Logs: JSON structured, indexed por label (service, severity, trace).
- ✓ Errors: Sentry plugin (opcional, actual $0 → USD ~5/mes).
- ✓ APM: Cloud Trace (tracing E2E requests, USD ~1-2/mes).
- **Budget alerts:** USD 100 (warning), USD 150 (critical).

**D15. Disaster Recovery:** Backup geograficamente distribuido.
- ✓ Fase A: GitHub snapshot (manual, `git push`).
- ✓ Fase B: Cloud SQL daily snapshots (single region, USD 5/mes).
- ✓ Fase C: Replicar snapshots a segunda región (US multiregion, USD +50/mes).
- **RTO:** < 1 día (snapshot restore), upgrade a < 1 hora (HA standby).
- **Decision:** Fase C decisión business (SLA req).

---

## 4. Testing y Dimensionamiento

### Load test representativo (pre-deploy)

```bash
# Scenario: 100 usuarios concurrentes, 10 min
# - 50 usuarios leyendo pedidos (GET /exports/pedidos?format=csv)
# - 30 usuarios actualizando stock (POST /stock)
# - 20 usuarios consultando clientes (GET /clientes)

# Tool: Apache JMeter o Locust (open source)
# Target: 500 req/min = 8.3 req/sec average

# Expected from Cloud Run:
#   - Latency p95: < 500 ms
#   - CPU: 40-60% per instance
#   - Memory: 400-600 MB per instance
#   - Error rate: < 0.1%
#   - Cost during test: USD 0.02 (10 min, auto-scaled)
```

### Dimensioning rationale

**Web (Next.js):** 1 GB RAM, 1 vCPU
```
Heap used: ~400 MB (node.js) + 600 MB (next.js cache)
Render time: 100-200 ms per request
Concurrency: 1 (CPU-bound SPA rendering)
Peak estimate: 100 req/s → 100 instances (unrealistic without cache)
Realistic peak: 20 req/s → 20 instances
```

**API (Hono):** 1 vCPU, 1 GB RAM
```
Memory: ~150 MB (hono) + 300 MB (db pool + buffers)
Latency: 50-500 ms (db query dependent)
Concurrency: 100 req/instance (I/O bound)
Peak estimate: 300 req/s → 3 instances (100 × 3)
Realistic peak: 50 req/s → 1 instance (sustained)
```

**Database (Cloud SQL):** db-custom-2-8
```
Connections: 25 (max_connections=100, pool=25 per API instance × 3)
CPU: 30-50% (small queries < 100 ms, batch < 1000 ms)
Storage: 50 GB actual (pedidos hist + indexes + bloat)
Upgrade trigger: CPU > 70% sustained, upgrade to db-custom-4-16
```

---

## 5. Cost Optimization Opportunities

| Oportunidad | Ahorro/mes | Esfuerzo | Prioridad |
|-------------|-----------|---------|-----------|
| Usar Cloud CDN + compression | USD 10-20 | 2 hrs | P2 (fase C) |
| DB query optimization (index analysis) | USD 20-30 | 8 hrs | P1 (phase C) |
| Reserved instances (1 year commitment) | USD 15-30% | 1 hr | P2 (phase C post-testing) |
| Shared GCP resources (org billing) | USD 5-10 | 2 hrs | P3 (depends on org setup) |
| Cloudflare free tier (vs paid) | USD 0-20 | 1 hr | P2 (current) |

---

## 6. Supuestos

1. **Tráfico:** 100-500 req/s promedio, picos 1000 req/s.
2. **Data size:** Pedidos ~100K records, SKUs ~10K, histórico 24 meses.
3. **SLA:** Actual = 99% (best effort), Fase C = 99.95% (HA).
4. **Concurrency:** 100 vendedores activos simultáneamente, 10 internal users.
5. **Latency tolerance:** p95 < 500 ms es aceptable.
6. **Disaster:** max 1 día RTO acceptable (phase B); < 1 hora phase C.
7. **Geography:** Usuarios en LATAM, CDN Cloudflare con PoP Buenos Aires.

---

## 7. Decisiones pendientes (bloqueantes para autorización)

### Strategicas

- [ ] **DEC-01:** ¿Mantener GitHub Pages post-F4 (paralelo) o full migration a Cloud Run?
  - Option A (actual): GitHub Pages + Cloud Run (2 sources).
  - Option B: Cloud Run only (single source of truth).
  - **Impact:** Cost (A = USD 0; B = USD 0, simplify ops).
  - **Owner:** Mariano (arquitectura).

- [ ] **DEC-02:** ¿SLA committed 99.95% (HA) o 99% (single-zone)?
  - Option A: 99%, USD 150/mes DB (phase B).
  - Option B: 99.95%, USD 325/mes DB (phase C, +delay 2-4 weeks).
  - **Impact:** Cost + setup time.
  - **Owner:** Mariano + product.

- [ ] **DEC-03:** ¿Cloudflare Pro (USD 20/mes) o free tier?
  - Option A: Free (DDoS basic, no cache rules).
  - Option B: Pro (DDoS advanced, page rules, workers edge API).
  - **Impact:** Cost + feature readiness.
  - **Owner:** DevOps/Mariano.

### Operacionales

- [ ] **DEC-04:** Database backup multiregion (phase C)?
  - Option A: USD 50/mes (extra region backup).
  - Option B: USD 0 (single region backups, 7 days retention).
  - **Impact:** RTO (A < 1 hr any region; B < 1 hr single region, manual restore other).
  - **Owner:** Mariano.

- [ ] **DEC-05:** Min instances Cloud Run (web)?
  - Option A: 0 instances (cold start 5-10 sec, costo USD 0 idle).
  - Option B: 1 instance (warm ~1 sec, costo +USD 10/mes).
  - **Impact:** UX vs cost (trade-off).
  - **Owner:** Product/Mariano.

- [ ] **DEC-06:** Auto-scaling max instances API?
  - Option A: 15 instances (cover 300 req/s peak).
  - Option B: 10 instances (cover 200 req/s, queue rest).
  - **Impact:** Cost + uptime.
  - **Owner:** DevOps/Mariano.

### Técnicas

- [ ] **DEC-07:** Cloud SQL private IP (via VPC)?
  - Option A: Public IP (current, simpler auth).
  - Option B: Private IP via Cloud SQL Auth (more secure, IAM-based).
  - **Impact:** Security + setup (1-2 hrs).
  - **Owner:** Security/DevOps.

- [ ] **DEC-08:** ORM migraciones automáticas (Drizzle)?
  - Option A: Yes (npm run migrate auto-runs en deploy).
  - Option B: Manual (DBA valida schema post-deploy).
  - **Impact:** Automation vs control.
  - **Owner:** Backend/DevOps.

- [ ] **DEC-09:** Secret Manager vs .env files?
  - Option A: Secret Manager (GCP managed, USD 0.5/mes + IAM).
  - Option B: .env en Secret Manager (hybrid).
  - **Impact:** Security + operational complexity.
  - **Owner:** Security.

### Compliance & Governance

- [ ] **DEC-10:** Audit logging (Cloud Audit Logs)?
  - Option A: Enable (USD ~2/mes, compliance required).
  - Option B: Disable (cost save USD 2/mes).
  - **Impact:** Compliance (SOX/PCI-DSS may require).
  - **Owner:** Compliance/Mariano.

- [ ] **DEC-11:** Data residency (Argentina only)?
  - Option A: us-central1 (current, no residency commitment).
  - Option B: southamerica-east1 (Argentina region, +latency testing).
  - **Impact:** Compliance (GDPR equivalent local law).
  - **Owner:** Legal/Mariano.

- [ ] **DEC-12:** Encryption at-rest (by default)?
  - Option A: Google-managed keys (default, free).
  - Option B: Customer-managed keys (CMK, USD ~1/mo + KMS ops).
  - **Impact:** Compliance + operational overhead.
  - **Owner:** Security.

### Financial & Procurement

- [ ] **DEC-13:** Budget approval (USD 162/mes phase B, USD 551/mes phase C)?
  - Option A: Yes, proceed.
  - Option B: No, stay on free tier (GitHub Pages only).
  - **Impact:** Modernization timeline.
  - **Owner:** Mariano (budget holder).

- [ ] **DEC-14:** Reserved instances (1-year commitment)?
  - Option A: Yes (30% discount, USD 100/mes save phase C).
  - Option B: No (flexibility, pay as you go).
  - **Impact:** Cost vs commitment risk.
  - **Owner:** Mariano/Finance.

- [ ] **DEC-15:** Terraform IaC (phase C) vs Console clicks (phase B)?
  - Option A: Terraform (reproducible, versioned).
  - Option B: Console (quick, manual).
  - **Impact:** Ops automation + maintainability.
  - **Owner:** DevOps/Mariano.

---

## 8. Timeline Propuesta

### Q4 2026 (R18 Nov-Dec)

```
✓ R18 Frente F: Dockerfiles staging, gates G8/G9, F4 runbook ready
✓ R18 FinOps: Propuesta final + 15 decisiones documentadas
  → PR DRAFT (CI passing, await approval)
```

### Q1 2027 (R19 Jan-Feb)

```
[ ] DEC-01 to DEC-15 decisiones ejecutivas (semana 1)
[ ] Cloud SQL instance creation (semana 2)
[ ] Cloud Run staging deployment (semana 3)
[ ] Load testing + optimization (semana 4)
  → Production deploy (semana 5-6, pending D2/D13 approval)
```

### Q2 2027 (Backlog)

```
[ ] Database HA upgrade (D7 decision)
[ ] Cloudflare Pro integration (D3 decision)
[ ] Disaster recovery automation (D4 decision)
```

---

## 9. Conclusiones y Recomendación

**Propuesta elegida:** Cloud Run (web + API) + Cloud SQL single-zone, región us-central1.

**Rationale:**
- ✓ Costo viable USD 162/mes (staging) → USD 551/mes (prod HA).
- ✓ Scaling automático (auto-scale web/API).
- ✓ Administración simplificada (Google Cloud managed services).
- ✓ Incrementalismo: start phase B (testing), grow to phase C (HA).

**Bloqueos R18:**
1. 15 decisiones humanas requieren aprobación (DEC-01 a DEC-15).
2. Presupuesto mínimo USD 51/mes (actual USD 3-23/mes).
3. No ejecutar Terraform apply hasta decisiones confirmadas (R18 §18 restricción).

**Next milestone:** Compilar respuestas DEC-01 a DEC-15, proceder con creación infraestructura en R19.

---

**Versión:** 1.0 (2026-12-01)
**Authored by:** R18 Frente F automation
**Review required by:** Mariano (arquitectura + presupuesto)
**Approval timeline:** Antes R19 start (2027-01-05)
