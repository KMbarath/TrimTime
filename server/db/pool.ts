import pg from "pg";
import type { AppConfig } from "../config.js";

const { Pool } = pg;

export function createPool(config: AppConfig) {
  return new Pool({
    connectionString: config.DATABASE_URL,
    ...(config.DATABASE_SSL === "true" ? { ssl: { rejectUnauthorized: true } } : {}),
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: "trimtime-api",
  });
}

export type DatabasePool = ReturnType<typeof createPool>;
