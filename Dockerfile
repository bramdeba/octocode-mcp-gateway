FROM node:22.23.5-slim AS builder

WORKDIR /app

# Install exactly the versions in package-lock.json (gateway + supergateway +
# @octocodeai/mcp as local deps). npm ci fails if the lockfile is out of date, so
# a rebuild never silently picks up newer, possibly incompatible, dependencies.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22.23.5-slim

WORKDIR /app

# Patch base-OS packages (libssl/libgcrypt/etc. age into CVEs), then drop npm
# and its bundled tar — the runtime never uses npm (server.js spawns the
# node_modules/.bin binaries directly).
RUN apt-get update \
    && apt-get upgrade -y \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/node_modules ./node_modules
COPY package.json server.js ./

ENV NODE_ENV=production
# Cloud Run injects PORT (default 8080); the gateway reads it.
CMD ["node", "server.js"]
