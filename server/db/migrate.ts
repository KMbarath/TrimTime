import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import pg from "pg";
import { loadConfig, loadMigrationDatabaseUrl } from "../config.js";
import { logger } from "../logger.js";

const { Pool } = pg;
const config = loadConfig();
const migrationDatabaseUrl = loadMigrationDatabaseUrl();
const migrationsDirectory = resolve(process.cwd(), "server/db/migrations");
const migrationNamePattern = /^\d{3}_[a-z0-9_]+\.sql$/;

async function migrate() {
  const pool = new Pool({
    connectionString: migrationDatabaseUrl,
    ...(config.DATABASE_SSL === "true" ? { ssl: { rejectUnauthorized: true } } : {}),
    max: 1,
  });
  const client = await pool.connect();

  try {
    await client.query("SELECT pg_advisory_lock($1)", [2_021_215]);
    await client.query("CREATE SCHEMA IF NOT EXISTS trimtime_meta");
    await client.query(`
      CREATE TABLE IF NOT EXISTS trimtime_meta.schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const appliedResult = await client.query<{ version: string }>("SELECT version FROM trimtime_meta.schema_migrations");
    const applied = new Set(appliedResult.rows.map(({ version }) => version));
    const files = (await readdir(migrationsDirectory))
      .filter((file) => migrationNamePattern.test(file))
      .sort();

    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = await readFile(resolve(migrationsDirectory, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO trimtime_meta.schema_migrations (version) VALUES ($1)", [file]);
        await client.query("COMMIT");
        logger.info({ migration: file }, "Database migration applied");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [2_021_215]);
    client.release();
    await pool.end();
  }
}

migrate().catch((error: unknown) => {
  logger.fatal({ err: error }, "Database migration failed");
  process.exitCode = 1;
});
