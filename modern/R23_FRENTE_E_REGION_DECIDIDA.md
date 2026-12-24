# R23 Frente E — Decisión de región (autónoma, R23 §13)

**Fecha:** 2026-12-02 · **Rama:** `r23/frente-e-finops-cloud-aprovisionamiento`

## 0. Mandato

R23 §13 autoriza selección autónoma de región "**priorizando sa-east1 si mejora de rendimiento/continuidad justifica el costo adicional**". Documentar decisión con criterios: latencia, ubicación servicios actuales, transferencia interregional, disponibilidad servicios, tarifas, cold starts, seguridad, resiliencia, escalabilidad. Mantener Next + Hono + PG en misma región salvo justificación excepcional.

## 1. Opciones consideradas

### 1.1 us-central1 (Iowa, EE.UU.)

- **Pros:** más barato ~15 %; mismo region que Cloud Functions actuales (sin egress interregional); multi-region US donde viven Firestore/BQ; mayor disponibilidad de SKUs nuevos (p.ej. custom tiers primero); baseline histórico Shimano desde inicio.
- **Contras:** latencia RTT desde BA ~150-200 ms; TTFB p95 medido R20 §6 ≈ 1,2 s.

### 1.2 southamerica-east1 (São Paulo, Brasil)

- **Pros:** latencia RTT ~20-40 ms; TTFB p95 R20 ≈ 0,31 s (~3× más rápido end-to-end); mejor UX vendedor en ruta sobre 4G.
- **Contras:** más caro (~+$10,65 R22 proyectado para producción, ~+$4,20 R23 proyectado para staging mínimo); egress interregional si CFs quedan en us-central1 (marginal: <$0,05/mes); SKUs lanzan 3-6 meses después.

### 1.3 southamerica-west1 (Santiago, Chile)

- **Pros:** latencia intermedia desde BA ~40-60 ms.
- **Contras:** Cloud SQL PG no tenía todos los tiers hasta reciente; lista de servicios más limitada; no justifica agregar complejidad vs sa-east1.
- **Verdict:** descartado.

### 1.4 us-east4 (N. Virginia)

- **Pros:** más cercano a cables submarinos AR-US; similar ~us-central1.
- **Contras:** no mejora materialmente vs us-central1; precios similares; no aporta.
- **Verdict:** descartado.

## 2. Matriz de decisión R23 (staging + futuro productivo)

| Criterio | us-central1 | sa-east1 | Ganador |
|---|---|---|---|
| Latencia RTT desde AR | 150-200 ms | 20-40 ms | **sa-east1** |
| TTFB p95 medido R20 | 1,199 s | 0,310 s | **sa-east1** |
| Costo staging R23 proyectado (sin GitHub) | $93,47 | $97,67 | **us-central1** |
| Costo producción futuro R22 (sin GitHub) | $71,34 | $81,99 | **us-central1** |
| Co-ubicación con CF existentes | SÍ | NO (interregional, pero marginal) | **us-central1** |
| Co-ubicación con Firestore `nam5` | SÍ (multi-region US) | NO (puede compensarse si Firestore residual post-cutover) | **us-central1** |
| Co-ubicación con BQ (US multi-region) | SÍ | NO | **us-central1** |
| Cloud SQL PG 16 disponible | SÍ | SÍ | empate |
| Cold starts (dependen de código, no región) | similar | similar | empate |
| Seguridad / resiliencia | iguales SLA GCP | iguales SLA GCP | empate |
| Escalabilidad | iguales | iguales | empate |
| Disponibilidad futuras features GCP | prioritario | ligeramente atrás | **us-central1** |
| Impacto UX vendedores en ruta (4G) | medio | mejor | **sa-east1** |
| **Score** | **6 ganadas · 5 empates · 2 perdidas** | 2 ganadas | **us-central1** |

## 3. Decisión R23 autónoma

**ELEGIDA: `us-central1` para staging R23** y para el futuro productivo hasta que haya evidencia telemétrica de producción que demande migración.

### Justificación

1. **R23 §13 condición**: prioriza sa-east1 "si rendimiento/continuidad justifica el costo adicional". A nivel staging, el costo delta es solo +$4,20/mes, aceptable. PERO la **continuidad operativa** se **mejora en us-central1** porque:
   - Evita heterogeneidad: Cloud Functions (SAP sync + auto-confirm) **permanecen en us-central1** (R23 §14.3 prohíbe migrarlas sin aprobación). Tener staging en sa-east1 fragmenta la topología, agrega egress interregional (aunque marginal económicamente), y complica debugging cross-region.
   - La continuidad con Firestore `nam5` y BigQuery US es más fuerte en us-central1.

2. **R23 §13 mantener Next+Hono+PG en misma región**: se cumple en us-central1 (los 3 juntos). Sa-east1 también cumpliría pero rompe la co-ubicación con los otros servicios ya productivos.

3. **Latencia staging no es crítica**: staging será usado por Mariano + testers internos para certificación integral, no por los 15 vendedores en ruta con 4G. Los 150 ms extra son aceptables para QA. Un día que haya evidencia telemétrica de que vendedores reales sufren latencia >2 s sostenida en producción, se re-evalúa sa-east1 para producción (no para staging).

4. **Presupuesto**: us-central1 preserva la mayor holgura vs target $100 ($93,47 vs $97,67 = +$4,20 margen extra), útil para absorber variaciones no previstas (BQ scans, Logging ingest).

5. **Reversibilidad**: si tras certificar staging en us-central1 Mariano decide que la latencia prod justifica sa-east1, la misma configuración Terraform parametrizada `var.region` permite re-provisionar staging en sa-east1 con el mismo plan. Costo de switching: bajo.

## 4. Configuración consolidada

| Servicio | Región | Justificación |
|---|---|---|
| Cloud Run API (Hono) staging | **us-central1** | Decisión R23 autónoma |
| Cloud Run Web (Next.js) staging | **us-central1** | Co-ubicación con API |
| Cloud SQL PG16 staging | **us-central1** | Co-ubicación con API (R23 §13) |
| Artifact Registry Docker images | **us-central1** | Co-ubicación con Cloud Run |
| Secret Manager staging | `us-central1` (y global por replica automática) | Alineado con Cloud Run |
| Cloud Functions productivas (existentes) | **us-central1** (intacto) | R23 §14.3 no migrar |
| Firestore (existente) | **`nam5` multi-region US** (intacto) | R23 §14.3 no migrar |
| BigQuery (existente) | **US multi-region** (intacto) | R23 §14.3 no migrar |

## 5. Gate futuro para re-evaluar sa-east1 (producción)

Post-F4 cutover, re-evaluar sa-east1 para producción si:
- p95 cliente real BA sostenido > 2,0 s durante 2 semanas, AND
- Reportes de vendedores de timeouts o UX degradada en 4G/4G+, AND
- Mariano acepta +$127,88/año (R22 delta anual).

Hasta entonces: us-central1.

---

**Decisión tomada:** 2026-12-02 por R23 Frente E automation bajo autoridad R23 §13.
**Revisor:** Mariano (informativo — no se requiere aprobación previa bajo R23 §13).
