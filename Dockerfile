# Stage 1: Build core, web PWA & server TypeScript
FROM node:24-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
COPY packages/mobile/package.json packages/mobile/
RUN npm ci --workspace=@miband-pulse/core --workspace=@miband-pulse/server --workspace=@miband-pulse/web --include-workspace-root

ARG APP_VERSION=""
ENV VITE_APP_VERSION=${APP_VERSION}

COPY packages/core packages/core
COPY packages/server packages/server
COPY packages/web packages/web

RUN npm run build

# Stage 2: Minimal production runtime (no native C++ compiler needed thanks to node:sqlite)
FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATA_DIR=/app/data

RUN apk add --no-cache su-exec

COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
COPY packages/mobile/package.json packages/mobile/
RUN npm ci --omit=dev --workspace=@miband-pulse/core --workspace=@miband-pulse/server \
 && npm cache clean --force

ARG APP_VERSION=""
ENV APP_VERSION=${APP_VERSION}

COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY --from=builder /app/packages/server/dist ./packages/server/dist
COPY --from=builder /app/packages/web/dist ./packages/web/dist

RUN mkdir -p /app/data && chown -R node:node /app/data

VOLUME ["/app/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD sh -c 'wget -T 4 -qO- "http://127.0.0.1:${PORT:-3000}/api/health" >/dev/null || exit 1'

ENTRYPOINT ["sh", "-c", "if [ \"$(id -u)\" = \"0\" ]; then mkdir -p \"${DATA_DIR:-/app/data}\" && chown -R node:node \"${DATA_DIR:-/app/data}\" && exec su-exec node \"$@\"; fi; exec \"$@\"", "--"]
CMD ["node", "packages/server/dist/index.js"]
