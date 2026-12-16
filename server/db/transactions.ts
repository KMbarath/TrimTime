import type { Pool, PoolClient } from "pg";
import type { AuthenticatedUser } from "../http/auth-context.js";

async function inTransaction<T>(pool: Pool, body: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await body(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function withSystemTransaction<T>(pool: Pool, body: (client: PoolClient) => Promise<T>) {
  return inTransaction(pool, async (client) => {
    await client.query("SELECT set_config('app.system', 'true', true)");
    return body(client);
  });
}

export function withUserTransaction<T>(pool: Pool, user: AuthenticatedUser, body: (client: PoolClient) => Promise<T>) {
  return inTransaction(pool, async (client) => {
    await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.user_role', $2, true)", [user.id, user.role]);
    return body(client);
  });
}

export function withUserSystemTransaction<T>(pool: Pool, user: AuthenticatedUser, body: (client: PoolClient) => Promise<T>) {
  return inTransaction(pool, async (client) => {
    await client.query(
      "SELECT set_config('app.user_id', $1, true), set_config('app.user_role', $2, true), set_config('app.system', 'true', true)",
      [user.id, user.role],
    );
    return body(client);
  });
}
