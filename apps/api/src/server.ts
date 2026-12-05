import { loadConfig } from "./config.js";
import { buildApp } from "./app.js";

const config = loadConfig();
const app = await buildApp(config);
if (config.DEMO_MODE) app.log.warn("DEMO MODE is ON: demo data may be present. Never enable in production.");
await app.listen({ host: config.API_HOST, port: config.API_PORT });

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    app.log.info(`${sig} received, shutting down`);
    app.close().then(() => process.exit(0), () => process.exit(1));
  });
}
