import fs from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { databasePoolOptions, requireProductionMigrationAuthorization } from "./config.js";

const { Pool } = pg;
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
requireProductionMigrationAuthorization();
const pool = new Pool(databasePoolOptions(databaseUrl));
const migrationsDir = path.join(process.cwd(), "migrations");

try {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const applied = await pool.query("SELECT name FROM schema_migrations");
  const appliedNames = new Set(applied.rows.map((row) => row.name));
  const files = (await fs.readdir(migrationsDir))
    .filter((name) => /^\d+.*\.sql$/.test(name) && !name.endsWith("_down.sql"))
    .sort();

  for (const name of files) {
    if (appliedNames.has(name)) continue;
    const sql = await fs.readFile(path.join(migrationsDir, name), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations(name) VALUES ($1)", [name]);
      await client.query("COMMIT");
      console.log(`Applied ${name}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
} finally {
  await pool.end();
}
