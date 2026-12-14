# Ochotona application image.
# Builds the workspace (server + web) and runs the backend, which serves the
# built UI. The managed reverse proxy runs as a separate official Traefik
# container in deploy/docker-compose.yml; this image runs in proxy mode
# (OCHOTONA_PROXY_MODE=external) and observes the proxy through its API.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/server/package.json apps/server/
COPY --from=build /app/apps/server/dist apps/server/dist
COPY --from=build /app/apps/web/dist apps/web/dist
# Run as a non-root user; persistent state lives in /var/lib/ochotona.
RUN useradd --system --home /var/lib/ochotona ochotona \
  && mkdir -p /var/lib/ochotona && chown -R ochotona /var/lib/ochotona
USER ochotona
ENV OCHOTONA_STATE_DIR=/var/lib/ochotona \
  OCHOTONA_PROXY_MODE=external \
  OCHOTONA_UI_BIND=0.0.0.0 \
  OCHOTONA_UI_PORT=8317
EXPOSE 8317
CMD ["node", "apps/server/dist/index.js"]