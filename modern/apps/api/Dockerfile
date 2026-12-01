# Multi-stage Dockerfile para API Hono
# Build: Node 20 LTS + pnpm + TS → JS
# Runtime: Node 20 slim + health endpoint

# ============ BUILD STAGE ============
FROM node:20-alpine AS builder

WORKDIR /build

# 1. Copy dependency files
COPY pnpm-lock.yaml package.json ./
COPY pnpm-workspace.yaml .
COPY modern/apps/api/package.json ./modern/apps/api/

# 2. Install pnpm + dependencies
RUN corepack enable pnpm && \
    pnpm install --frozen-lockfile

# 3. Copy source (excluding node_modules)
COPY . .

# 4. Build (compile TS → JS, bundle)
RUN cd modern/apps/api && \
    pnpm build

# 5. Prune to production only (remove dev deps)
RUN pnpm prune --prod --config.ignore-scripts=true

# ============ RUNTIME STAGE ============
FROM node:20-slim

WORKDIR /app

# 1. Copy runtime artifacts from builder (ownership set in step 4)
COPY --from=builder /build/node_modules ./node_modules
COPY --from=builder /build/modern/apps/api/dist ./dist
COPY --from=builder /build/modern/apps/api/package.json .

# 2. Health check endpoint exposed
# (assumes dist/index.js exports Hono app on PORT env var)
ENV NODE_ENV=production
ENV PORT=3001

# 3. Health check (R19 §5: validated)
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "require('http').get('http://localhost:${PORT}/-/health', (r) => { if (r.statusCode !== 200) throw new Error(r.statusCode); })" || exit 1

# 4. Non-root user (R19 §5: security hardening).
# node:20-slim ships with `node` user (uid 1000). Drop root before CMD.
RUN chown -R node:node /app
USER node

# 5. Expose port
EXPOSE 3001

# 6. Run
CMD ["node", "dist/index.js"]
