# Multi-stage Dockerfile para Web Next.js
# Build: Node 20 LTS + pnpm + Next.js → standalone
# Runtime: Node 20 slim + health endpoint

# ============ BUILD STAGE ============
FROM node:20-alpine AS builder

WORKDIR /build

# 1. Copy dependency files
COPY pnpm-lock.yaml package.json ./
COPY pnpm-workspace.yaml .
COPY modern/apps/web/package.json ./modern/apps/web/

# 2. Install pnpm + dependencies
RUN corepack enable pnpm && \
    pnpm install --frozen-lockfile

# 3. Copy source (excluding node_modules, .next)
COPY . .

# 4. Build Next.js (output mode: standalone)
# Requires next.config.js to have: output: 'standalone'
RUN cd modern/apps/web && \
    pnpm build

# ============ RUNTIME STAGE ============
FROM node:20-slim

WORKDIR /app

# 1. Copy only necessary artifacts (ownership set in step 5)
COPY --from=builder /build/modern/apps/web/.next/standalone ./
COPY --from=builder /build/modern/apps/web/.next/static ./.next/static
COPY --from=builder /build/modern/apps/web/public ./public

# 2. Environment
ENV NODE_ENV=production
ENV PORT=3000
ENV NEXT_TELEMETRY_DISABLED=1

# 3. Health check endpoint (R19 §5: validated)
# (assumes Next.js server listening on PORT)
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('http').get('http://localhost:${PORT}/api/health', (r) => { if (r.statusCode !== 200) throw new Error(r.statusCode); })" || exit 1

# 4. Expose port
EXPOSE 3000

# 5. Non-root user (R19 §5: security hardening).
# node:20-slim ships with `node` user (uid 1000). Drop root before CMD.
RUN chown -R node:node /app
USER node

# 6. Run (standalone server)
CMD ["node", "server.js"]
