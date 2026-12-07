import { loadConfig } from "./config.js";
import { buildApp } from "./app.js";
import { flushErrorReports, initErrorReporting } from "./observability/errors.js";
import { serveMetrics } from "./observability/metrics.js";

const config = loadConfig();
initErrorReporting({ dsn: config.SENTRY_DSN, environment: config.SENTRY_ENVIRONMENT, release: config.APP_RELEASE, service: "api" });
const app = await buildApp(config);
if (config.DEMO_MODE) app.log.warn("DEMO MODE is ON: demo data may be present. Never enable in production.");
await app.listen({ host: config.API_HOST, port: config.API_PORT });
const metricsServer = serveMetrics(app.metricsRegistry, config.METRICS_HOST, config.METRICS_PORT);
if (metricsServer) app.log.info(`metrics on http://${config.METRICS_HOST}:${config.METRICS_PORT}/metrics`);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    app.log.info(`${sig} received, shutting down`);
    // Stop accepting requests, let in-flight ones finish, then close pools.
    metricsServer?.close();
    app.close().then(() => flushErrorReports()).then(() => process.exit(0), () => process.exit(1));
  });
}
