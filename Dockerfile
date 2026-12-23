# Build stage
FROM node:22-slim AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src/ ./src/
RUN npx tsc

# Runtime stage
FROM node:22-slim

WORKDIR /app

# Runtime files must be readable by appuser even from a 0600 checkout.
COPY --chmod=0644 package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY brand/fonts/ ./brand/fonts/
COPY brand/logo/spacefolding-logo.js ./brand/logo/
RUN chmod -R u=rwX,go=rX ./brand

RUN groupadd -r appuser && useradd -r -g appuser -d /app -s /sbin/nologin appuser

RUN mkdir -p /app/data/models && chown -R appuser:appuser /app/data

ENV NODE_ENV=production
ENV DB_PATH=/app/data/spacefolding.db
ENV MODEL_PATH=/app/data/models
ENV WEB_PORT=8080

EXPOSE 3000
EXPOSE 8080

VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD node dist/main.js health || exit 1

USER appuser

ENTRYPOINT ["node", "dist/main.js"]
CMD ["serve"]
