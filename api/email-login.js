import { AuthError } from "./errors.js";
import { randomUUID } from "node:crypto";

export function normalizeEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  const [local, domain] = email.split("@");
  if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]{1,64}@[a-z0-9.-]+$/.test(email) ||
      local.startsWith(".") || local.endsWith(".") || local.includes("..") || !domain.includes(".") ||
      domain.split(".").some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) {
    throw new AuthError("Enter a valid email address.", 400);
  }
  return email;
}

const conflict = () => ({ error: new AuthError("This contact is already in use. Sign in with your original method.", 409) });

export async function emailLogin(client, email, name, createSession, intent) {
  // Only a verified mapping can authenticate an account, never an editable profile.
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [email]);
  const found = await client.query(
    "SELECT u.* FROM verified_email_logins v JOIN users u ON v.user_id=u.id WHERE v.email=$1 FOR UPDATE OF u", [email]);
  let user = found.rows[0];
  if (!user && intent === "signin") return { error: new AuthError("No account found. Please create an account to continue.", 409) };
  if (user && intent === "signup") return { error: new AuthError("An account already exists. Please sign in to continue.", 409) };
  const created = !user;
  if (!user) {
    if ((await client.query("SELECT 1 FROM users WHERE lower(btrim(email))=$1 LIMIT 1", [email])).rowCount) return conflict();
    const inserted = await client.query(
      "INSERT INTO users(id,email,role,status) VALUES($1,$2,'customer','active') ON CONFLICT DO NOTHING RETURNING *",
      [randomUUID(), email]);
    user = inserted.rows[0];
    if (!user) return conflict();
    await client.query("INSERT INTO verified_email_logins(user_id,email) VALUES($1,$2)", [user.id, email]);
    await client.query("INSERT INTO customer_profiles(user_id) VALUES($1)", [user.id]);
    if (name) await client.query("INSERT INTO user_profiles(user_id,display_name) VALUES($1,$2)", [user.id, name]);
  }
  if (user.status !== "active" || user.role !== "customer") {
    return { error: new AuthError("Use your authorized mobile sign-in.", 403) };
  }
  return { result: { ...await createSession(client, user), created } };
}

export async function attachMobile(client, actor, phone, aliases) {
  const valid = await client.query(
    `SELECT u.id FROM users u JOIN verified_email_logins v ON v.user_id=u.id
       JOIN auth_sessions s ON s.user_id=u.id
       WHERE u.id=$1 AND s.id=$2 AND s.revoked_at IS NULL AND s.expires_at>now()
         AND u.status='active' AND u.role='customer' AND u.phone IS NULL FOR UPDATE OF u`,
    [actor.id, actor.sessionId]);
  if (!valid.rowCount) return { error: new AuthError("Sign in again to verify your mobile.", 403) };
  const matches = await client.query(
    "SELECT 1 FROM users WHERE regexp_replace(phone, '[()[:space:].-]', '', 'g')=ANY($1::text[]) LIMIT 1",
    [[...aliases, "+" + phone.slice(3)]]);
  if (matches.rowCount) return conflict();
  await client.query("UPDATE users SET phone=$2,updated_at=now() WHERE id=$1", [actor.id, phone]);
  await client.query("UPDATE customer_profiles SET phone=$2 WHERE user_id=$1", [actor.id, phone]);
  return { result: { phone } };
}
