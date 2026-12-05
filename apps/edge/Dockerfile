# Lensmon Edge agent image. Build context: repository root.
#   docker build -f apps/edge/Dockerfile -t lensmon-edge:1.0.0 .
# The agent bundles the camera probe library from apps/api/src (no API runtime code is included).
FROM node:22-bookworm-slim AS build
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

FROM node:22-bookworm-slim
# ffmpeg relays camera streams without re-encoding (-c copy).
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates tini \
 && rm -rf /var/lib/apt/lists/* && useradd --system --uid 10001 lensmon && mkdir /data && chown lensmon /data
COPY --from=build /repo/apps/edge/dist/lensmon-edge.mjs /opt/lensmon/lensmon-edge.mjs
ENV LENSMON_STATE_FILE=/data/edge-state.json NODE_ENV=production
VOLUME /data
USER lensmon
ENTRYPOINT ["/usr/bin/tini", "--", "node", "/opt/lensmon/lensmon-edge.mjs"]
CMD ["run"]
