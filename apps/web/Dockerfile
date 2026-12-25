# Build context: repository root.  docker build -f apps/web/Dockerfile .
FROM node:22-bookworm-slim AS deps
WORKDIR /repo
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @lensmon/web...

# The Edge agent bundle, offered for download on the Edge devices page (Windows / no-Docker installs).
FROM node:22-bookworm-slim AS edge
WORKDIR /repo
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/edge/package.json apps/edge/
RUN pnpm install --frozen-lockfile --filter @lensmon/edge... --filter @lensmon/api
COPY apps/api/src apps/api/src
COPY apps/api/tsconfig.json apps/api/
COPY apps/edge apps/edge
RUN pnpm --filter @lensmon/edge build

FROM deps AS build
COPY apps/web apps/web
ENV NEXT_TELEMETRY_DISABLED=1
# API_INTERNAL_URL is read at build time for rewrites; compose passes it.
ARG API_INTERNAL_URL=http://api:4000
ENV API_INTERNAL_URL=$API_INTERNAL_URL
# Image name shown in the Edge enrolment instructions.
ARG NEXT_PUBLIC_EDGE_DOCKER_IMAGE=lensmon-edge:1.0.0
ENV NEXT_PUBLIC_EDGE_DOCKER_IMAGE=$NEXT_PUBLIC_EDGE_DOCKER_IMAGE
RUN pnpm --filter @lensmon/web build

FROM node:22-bookworm-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
WORKDIR /repo
RUN corepack enable && useradd --system --uid 10001 lensmon
COPY --from=deps /repo/node_modules node_modules
COPY --from=deps /repo/apps/web/node_modules apps/web/node_modules
COPY --from=build /repo/apps/web/.next apps/web/.next
COPY apps/web/package.json apps/web/next.config.ts apps/web/
COPY apps/web/public apps/web/public
COPY --from=edge /repo/apps/edge/dist/lensmon-edge.mjs apps/web/public/downloads/lensmon-edge.mjs
WORKDIR /repo/apps/web
USER lensmon
EXPOSE 3000
CMD ["node_modules/.bin/next", "start", "-p", "3000"]
