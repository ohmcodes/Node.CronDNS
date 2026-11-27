# syntax=docker/dockerfile:1
# CronDNS - self-hosted Namecheap DDNS + subdomain manager
# No native modules (node:sqlite + crypto.scrypt), so no build toolchain is needed.

############################
# Stage 1: production deps #
############################
FROM node:lts-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

#####################
# Stage 2: runtime  #
#####################
FROM node:lts-alpine AS runtime

# tini: PID 1 / signal forwarding
# curl: needed by raw shell-mode jobs (e.g. curl ... ifconfig.me)
# ca-certificates: HTTPS to Namecheap / IP providers
# tzdata: honour TZ
RUN apk add --no-cache tini curl ca-certificates tzdata

WORKDIR /app

COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node . .

# Data volume (SQLite DB, secrets.json, backups/) must be writable by the node user (uid 1000)
RUN mkdir -p /data /data/backups && chown -R node:node /data

ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=8080 \
    HOST_PROC=/host/proc \
    HOST_SYS=/host/sys \
    NPM_CONFIG_CACHE=/tmp/.npm \
    NPM_CONFIG_UPDATE_NOTIFIER=false

USER node

EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server/index.js"]
