# Build context: repository root.  docker build -f apps/api/Dockerfile .
FROM node:22-bookworm-slim AS deps
WORKDIR /repo
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @lensmon/api...

FROM deps AS build
COPY apps/api apps/api
RUN pnpm --filter @lensmon/api build

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /repo
# ffmpeg: the worker takes one still from a camera stream for hygiene photos (run as a separate process, not linked).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
RUN corepack enable && useradd --system --uid 10001 lensmon
COPY --from=deps /repo/node_modules node_modules
COPY --from=deps /repo/apps/api/node_modules apps/api/node_modules
COPY --from=build /repo/apps/api/dist apps/api/dist
COPY apps/api/package.json apps/api/
COPY apps/api/migrations apps/api/migrations
WORKDIR /repo/apps/api
USER lensmon
EXPOSE 4000
CMD ["node", "dist/src/server.js"]
