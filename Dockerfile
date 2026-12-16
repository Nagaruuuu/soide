FROM node:22-slim AS frontend-build
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:22-slim AS runtime
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 sqlite3 ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci --omit=dev
COPY backend/ ./
COPY --from=frontend-build /app/frontend/dist /app/frontend/dist

RUN mkdir -p /data /data/syllabus /app/backend/uploads/books \
  && chmod +x /app/backend/scripts/backup-db.sh

ENV NODE_ENV=production \
    PORT=8010 \
    PYTHON_BIN=python3 \
    SERVE_FRONTEND=1 \
    FRONTEND_DIST=/app/frontend/dist \
    DATABASE_PATH=/data/soide.db \
    SYLLABUS_DIR=/data/syllabus \
    TRUST_PROXY=1 \
    ALLOW_SERVER_OCR=0 \
    AI_CACHE_ENABLED=1 \
    AUTH_REQUIRED=1

EXPOSE 8010
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8010/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
