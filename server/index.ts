import { createServer } from "node:http";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createPool } from "./db/pool.js";
import { createOtpDelivery } from "./modules/auth/delivery.js";
import { AuthService } from "./modules/auth/service.js";
import { logger } from "./logger.js";

const config = loadConfig();
const pool = createPool(config);
const authService = new AuthService(pool, config, createOtpDelivery(config));
const app = createApp({ config, pool, authService });
const server = createServer(app);

server.listen(config.API_PORT, "0.0.0.0", () => {
  logger.info({ port: config.API_PORT }, "TrimTime API listening");
});

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Shutting down TrimTime API");
  server.close((error) => {
    if (error) logger.error({ err: error }, "HTTP server shutdown failed");
  });
  await pool.end();
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
