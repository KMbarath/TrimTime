import { SignJWT } from "jose/jwt/sign";
import { jwtVerify } from "jose/jwt/verify";
import type { AppConfig } from "../../config.js";
import type { AccountRole } from "../../http/auth-context.js";

export interface TokenIdentity {
  id: string;
  role: AccountRole;
}

function accessKey(config: AppConfig) {
  return new TextEncoder().encode(config.ACCESS_TOKEN_SECRET);
}

export async function createAccessToken(identity: TokenIdentity, config: AppConfig) {
  return new SignJWT({ role: identity.role })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(identity.id)
    .setIssuedAt()
    .setExpirationTime(`${config.ACCESS_TOKEN_TTL_SECONDS}s`)
    .setIssuer("trimtime-api")
    .setAudience("trimtime-app")
    .sign(accessKey(config));
}

export async function verifyAccessToken(token: string, config: AppConfig): Promise<TokenIdentity> {
  const { payload } = await jwtVerify(token, accessKey(config), {
    algorithms: ["HS256"],
    issuer: "trimtime-api",
    audience: "trimtime-app",
  });
  const role = payload.role;
  if (typeof payload.sub !== "string" || !["customer", "owner", "barber", "admin"].includes(String(role))) {
    throw new Error("Invalid access token claims");
  }
  return { id: payload.sub, role: role as AccountRole };
}
