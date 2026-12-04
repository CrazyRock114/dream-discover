# syntax=docker/dockerfile:1

FROM node:20-slim AS builder

WORKDIR /app

# Install exact workspace pnpm version
RUN npm install -g pnpm@9.0.0

# Copy workspace manifests first to maximize layer caching
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc ./
COPY server/package.json ./server/
COPY client/package.json ./client/

# Install only server workspace dependencies (including devDeps for esbuild)
RUN pnpm install --frozen-lockfile --filter=server...

# Copy server source and bundle production build
COPY server ./server
RUN pnpm --filter server run build

# Produce standalone production node_modules for server only
RUN pnpm --filter=server --prod deploy /prod/server

FROM node:20-slim AS runner

# Install ffmpeg for audio transcoding (m4a/aac/mp4 -> mp3)
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
WORKDIR /app

# Copy only runtime artifacts owned by non-root node user
COPY --from=builder --chown=node:node /prod/server/package.json ./package.json
COPY --from=builder --chown=node:node /prod/server/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/server/dist ./dist

USER node
EXPOSE 9091

CMD ["node", "--dns-result-order=ipv4first", "dist/index.js"]
