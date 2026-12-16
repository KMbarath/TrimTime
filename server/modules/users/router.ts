import { Router } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { HttpError } from "../../http/errors.js";
import { sendSuccess } from "../../http/response.js";
import { withUserTransaction } from "../../db/transactions.js";

interface UserProfileRow {
  id: string;
  phone_e164: string;
  display_name: string;
  email: string | null;
  primary_role: string;
  phone_verified_at: Date | null;
  created_at: Date;
}

const profilePatchSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  email: z.string().email().max(254).transform((email) => email.toLowerCase()).nullable().optional(),
}).strict().refine((profile) => profile.displayName !== undefined || profile.email !== undefined);

export function createUsersRouter(pool: Pool) {
  const router = Router();

  router.get("/me", async (request, response) => {
    if (!request.auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const user = await withUserTransaction(pool, request.auth, async (client) => {
      const result = await client.query<UserProfileRow>(
        `SELECT id, phone_e164, display_name, email, primary_role, phone_verified_at, created_at
         FROM users
         WHERE id = $1 AND status = 'active' AND deleted_at IS NULL`,
        [request.auth!.id],
      );
      return result.rows[0];
    });
    if (!user) throw new HttpError(404, "PROFILE_NOT_FOUND", "Your profile could not be found");
    sendSuccess(response, 200, "Profile loaded", {
      id: user.id,
      phone: user.phone_e164,
      displayName: user.display_name,
      email: user.email,
      role: user.primary_role,
      phoneVerified: user.phone_verified_at !== null,
      createdAt: user.created_at.toISOString(),
    });
  });

  router.patch("/me", async (request, response) => {
    if (!request.auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const parsed = profilePatchSchema.safeParse(request.body);
    if (!parsed.success) throw new HttpError(400, "INVALID_PROFILE", "Provide a valid profile update");

    const user = await withUserTransaction(pool, request.auth, async (client) => {
      const { displayName, email } = parsed.data;
      const result = await client.query<UserProfileRow>(
        `UPDATE users
         SET display_name = COALESCE($2, display_name),
             email = CASE WHEN $3::boolean THEN $4::text ELSE email END,
             updated_at = now()
         WHERE id = $1 AND status = 'active' AND deleted_at IS NULL
         RETURNING id, phone_e164, display_name, email, primary_role, phone_verified_at, created_at`,
        [request.auth!.id, displayName ?? null, email !== undefined, email ?? null],
      );
      return result.rows[0];
    });
    if (!user) throw new HttpError(404, "PROFILE_NOT_FOUND", "Your profile could not be found");

    sendSuccess(response, 200, "Profile updated", {
      id: user.id,
      phone: user.phone_e164,
      displayName: user.display_name,
      email: user.email,
      role: user.primary_role,
      phoneVerified: user.phone_verified_at !== null,
      createdAt: user.created_at.toISOString(),
    });
  });

  return router;
}
