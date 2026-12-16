import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import express, { Router } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import type { AppConfig } from "../../config.js";
import { withUserSystemTransaction } from "../../db/transactions.js";
import { requireRoles } from "../../http/authenticate.js";
import { HttpError } from "../../http/errors.js";
import { sendSuccess } from "../../http/response.js";

const uuid = z.string().uuid();
const time = z.string().regex(/^\d{2}:\d{2}$/);
const hours = z.array(z.object({
  dayOfWeek: z.number().int().min(0).max(6),
  isClosed: z.boolean(),
  opensAt: time.nullable(),
  closesAt: time.nullable(),
}).strict()).length(7).refine(
  (items) => new Set(items.map(({ dayOfWeek }) => dayOfWeek)).size === 7
    && items.some(({ isClosed }) => !isClosed)
    && items.every(({ isClosed, opensAt, closesAt }) =>
      isClosed ? opensAt === null && closesAt === null : opensAt !== null && closesAt !== null && opensAt < closesAt),
);

const createSalonSchema = z.object({
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(4000).default(""),
  chairCount: z.number().int().min(1).max(100),
  branch: z.object({
    name: z.string().trim().min(2).max(120),
    phone: z.string().regex(/^\+[1-9]\d{7,14}$/).nullable().optional(),
    addressLine1: z.string().trim().min(2).max(200),
    locality: z.string().trim().min(2).max(120),
    city: z.string().trim().min(2).max(120),
    region: z.string().trim().min(2).max(120),
    postalCode: z.string().trim().min(2).max(20),
    countryCode: z.string().regex(/^[A-Z]{2}$/).default("IN"),
    timezone: z.string().min(1).max(80),
    appointmentSlotIntervalMinutes: z.number().int().min(5).max(60).default(15),
    latitude: z.number().finite().min(-90).max(90).optional(),
    longitude: z.number().finite().min(-180).max(180).optional(),
    hours,
  }).strict().refine(
    ({ latitude, longitude }) => (latitude === undefined) === (longitude === undefined),
    { message: "Latitude and longitude must be provided together", path: ["latitude", "longitude"] },
  ),
}).strict();

const createServiceSchema = z.object({
  branchId: uuid,
  name: z.string().trim().min(2).max(120),
  category: z.string().trim().min(2).max(100),
  description: z.string().trim().max(1000).default(""),
  price: z.number().finite().min(0).max(1000000),
  currency: z.string().regex(/^[A-Z]{3}$/),
  durationMinutes: z.number().int().min(5).max(480),
  bufferMinutes: z.number().int().min(0).max(120).default(0),
}).strict();

const bookingSettingsSchema = z.object({
  appointmentSlotIntervalMinutes: z.number().int().min(5).max(60),
}).strict();

const createBarberSchema = z.object({
  branchId: uuid,
  displayName: z.string().trim().min(1).max(120),
  phone: z.string().regex(/^\+[1-9]\d{7,14}$/),
  serviceIds: z.array(uuid).min(1).max(50),
  schedule: z.array(z.object({
    dayOfWeek: z.number().int().min(0).max(6),
    isAvailable: z.boolean(),
    startsAt: time.nullable(),
    endsAt: time.nullable(),
  }).strict()).length(7).refine(
    (items) => new Set(items.map(({ dayOfWeek }) => dayOfWeek)).size === 7
      && items.some(({ isAvailable }) => isAvailable)
      && items.every(({ isAvailable, startsAt, endsAt }) =>
        isAvailable ? startsAt !== null && endsAt !== null && startsAt < endsAt : startsAt === null && endsAt === null),
  ),
}).strict();

function parse<T>(schema: z.ZodType<T>, value: unknown, code: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new HttpError(400, code, parsed.error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`).join("; "));
  }
  return parsed.data;
}

function slugBase(name: string) {
  return name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 140) || "salon";
}

function imageExtension(buffer: Buffer) {
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return ".jpg";
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return ".png";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return ".webp";
  throw new HttpError(400, "INVALID_IMAGE", "Upload a valid JPEG, PNG, or WebP image");
}

export function createOwnerRouter(pool: Pool, config: AppConfig) {
  const router = Router();
  router.use(requireRoles("owner"));

  router.get("/salons", async (request, response) => {
    const salons = await withUserSystemTransaction(pool, request.auth!, async (client) => {
      const result = await client.query(
        `SELECT s.id, s.name, s.slug, s.description,
                s.verification_status AS "verificationStatus",
                s.is_active AS "isActive", s.image_url AS "imageUrl",
                COALESCE(jsonb_agg(jsonb_build_object(
                  'id', b.id, 'name', b.name, 'addressLine1', b.address_line_1,
                  'locality', b.locality, 'city', b.city, 'timezone', b.timezone,
                  'appointmentSlotIntervalMinutes', b.appointment_slot_interval_minutes,
                  'latitude', ST_Y(b.location::geometry), 'longitude', ST_X(b.location::geometry)
                ) ORDER BY b.name) FILTER (WHERE b.id IS NOT NULL), '[]'::jsonb) AS branches
         FROM salons s
         LEFT JOIN salon_branches b ON b.salon_id = s.id AND b.deleted_at IS NULL
         WHERE s.owner_user_id = $1 AND s.deleted_at IS NULL
         GROUP BY s.id
         ORDER BY s.created_at DESC`,
        [request.auth!.id],
      );
      return result.rows;
    });
    sendSuccess(response, 200, "Your salons loaded", { salons });
  });

  router.post("/salons", async (request, response) => {
    const input = parse(createSalonSchema, request.body, "INVALID_SALON");
    try {
      Intl.DateTimeFormat("en", { timeZone: input.branch.timezone });
    } catch {
      throw new HttpError(400, "INVALID_TIMEZONE", "Choose a valid IANA timezone");
    }

    const salon = await withUserSystemTransaction(pool, request.auth!, async (client) => {
      const ownerName = await client.query(
        "UPDATE owner_profiles SET business_name = $2, updated_at = now() WHERE user_id = $1",
        [request.auth!.id, input.name],
      );
      if (!ownerName.rowCount) throw new HttpError(403, "OWNER_PROFILE_REQUIRED", "Complete owner registration before adding a salon");
      const verificationStatus = config.SALON_AUTO_VERIFY === "true" ? "verified" : "pending";
      const isActive = config.SALON_AUTO_VERIFY === "true";
      const insertedSalon = await client.query<{ id: string; slug: string; name: string; verificationStatus: string; isActive: boolean; imageUrl: string | null }>(
        `INSERT INTO salons (owner_user_id, name, slug, description, verification_status, is_active)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, slug, name, verification_status AS "verificationStatus",
                   is_active AS "isActive", image_url AS "imageUrl"`,
        [request.auth!.id, input.name, `${slugBase(input.name)}-${randomUUID().slice(0, 8)}`, input.description, verificationStatus, isActive],
      );
      const created = insertedSalon.rows[0]!;
      const branchInput = input.branch;
      const branchResult = await client.query<{ id: string }>(
        `INSERT INTO salon_branches
           (salon_id, name, phone_e164, address_line_1, locality, city, region, postal_code,
              country_code, timezone, location, appointment_slot_interval_minutes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
           CASE WHEN $11::double precision IS NULL OR $12::double precision IS NULL THEN NULL
                  ELSE ST_SetSRID(ST_MakePoint($12::double precision, $11::double precision), 4326)::geography END,
             $13)
         RETURNING id`,
        [created.id, branchInput.name, branchInput.phone ?? null, branchInput.addressLine1,
          branchInput.locality, branchInput.city, branchInput.region, branchInput.postalCode,
            branchInput.countryCode, branchInput.timezone, branchInput.latitude ?? null, branchInput.longitude ?? null,
            branchInput.appointmentSlotIntervalMinutes],
      );
      const branchId = branchResult.rows[0]!.id;
      for (const day of branchInput.hours) {
        await client.query(
          `INSERT INTO salon_business_hours (branch_id, day_of_week, opens_at, closes_at, is_closed)
           VALUES ($1, $2, $3, $4, $5)`,
          [branchId, day.dayOfWeek, day.opensAt, day.closesAt, day.isClosed],
        );
      }
      for (let chairNumber = 1; chairNumber <= input.chairCount; chairNumber += 1) {
        await client.query("INSERT INTO chairs (branch_id, name) VALUES ($1, $2)", [branchId, `Chair ${chairNumber}`]);
      }
      return {
        ...created,
        description: input.description,
        branches: [{
          id: branchId,
          name: branchInput.name,
          addressLine1: branchInput.addressLine1,
          locality: branchInput.locality,
          city: branchInput.city,
          timezone: branchInput.timezone,
          appointmentSlotIntervalMinutes: branchInput.appointmentSlotIntervalMinutes,
          latitude: branchInput.latitude ?? null,
          longitude: branchInput.longitude ?? null,
        }],
      };
    });
    sendSuccess(response, 201, "Salon created", salon);
  });

  router.get("/salons/:salonId/services", async (request, response) => {
    const salonId = parse(uuid, request.params.salonId, "INVALID_SALON_ID");
    const services = await withUserSystemTransaction(pool, request.auth!, async (client) => {
      const access = await client.query("SELECT 1 FROM salons WHERE id = $1 AND owner_user_id = $2 AND deleted_at IS NULL", [salonId, request.auth!.id]);
      if (!access.rowCount) throw new HttpError(404, "SALON_NOT_FOUND", "Your salon could not be found");
      const result = await client.query(
        `SELECT sv.id, sv.branch_id AS "branchId", b.name AS "branchName", sv.name, sv.category,
                sv.description, sv.price, sv.currency, sv.duration_minutes AS "durationMinutes",
                sv.buffer_minutes AS "bufferMinutes", sv.is_active AS "isActive"
         FROM services sv JOIN salon_branches b ON b.id = sv.branch_id
         WHERE sv.salon_id = $1 AND sv.deleted_at IS NULL
         ORDER BY b.name, sv.category, sv.name`,
        [salonId],
      );
      return result.rows;
    });
    sendSuccess(response, 200, "Salon services loaded", { services });
  });

  router.post("/salons/:salonId/services", async (request, response) => {
    const salonId = parse(uuid, request.params.salonId, "INVALID_SALON_ID");
    const input = parse(createServiceSchema, request.body, "INVALID_SERVICE");
    const service = await withUserSystemTransaction(pool, request.auth!, async (client) => {
      const branch = await client.query(
        `SELECT b.id FROM salon_branches b JOIN salons s ON s.id = b.salon_id
         WHERE b.id = $1 AND s.id = $2 AND s.owner_user_id = $3 AND b.deleted_at IS NULL AND s.deleted_at IS NULL`,
        [input.branchId, salonId, request.auth!.id],
      );
      if (!branch.rowCount) throw new HttpError(404, "BRANCH_NOT_FOUND", "Choose a branch belonging to your salon");
      const inserted = await client.query(
        `INSERT INTO services (salon_id, branch_id, name, category, description, price, currency, duration_minutes, buffer_minutes)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, branch_id AS "branchId", name, category, description, price, currency,
                   duration_minutes AS "durationMinutes", buffer_minutes AS "bufferMinutes"`,
        [salonId, input.branchId, input.name, input.category, input.description, input.price,
          input.currency, input.durationMinutes, input.bufferMinutes],
      );
      return {
        ...inserted.rows[0]!,
        price: Number(inserted.rows[0]!.price),
      };
    });

    sendSuccess(response, 201, "Service added", service);
  });

  router.patch("/salons/:salonId/branches/:branchId/booking-settings", async (request, response) => {
    const salonId = parse(uuid, request.params.salonId, "INVALID_SALON_ID");
    const branchId = parse(uuid, request.params.branchId, "INVALID_BRANCH_ID");
    const input = parse(bookingSettingsSchema, request.body, "INVALID_BOOKING_SETTINGS");
    const branch = await withUserSystemTransaction(pool, request.auth!, async (client) => {
      const result = await client.query<{ appointmentSlotIntervalMinutes: number }>(
        `UPDATE salon_branches branch
         SET appointment_slot_interval_minutes = $3, updated_at = now()
         FROM salons salon
         WHERE branch.id = $1 AND branch.salon_id = $2
           AND salon.id = $2 AND salon.owner_user_id = $4
           AND branch.deleted_at IS NULL AND salon.deleted_at IS NULL
         RETURNING branch.appointment_slot_interval_minutes AS "appointmentSlotIntervalMinutes"`,
        [branchId, salonId, input.appointmentSlotIntervalMinutes, request.auth!.id],
      );
      if (!result.rows[0]) throw new HttpError(404, "BRANCH_NOT_FOUND", "Choose a branch belonging to your salon");
      return result.rows[0];
    });
    sendSuccess(response, 200, "Booking settings updated", branch);
  });

  router.get("/salons/:salonId/barbers", async (request, response) => {
    const salonId = parse(uuid, request.params.salonId, "INVALID_SALON_ID");
    const barbers = await withUserSystemTransaction(pool, request.auth!, async (client) => {
      const owner = await client.query("SELECT 1 FROM salons WHERE id = $1 AND owner_user_id = $2 AND deleted_at IS NULL", [salonId, request.auth!.id]);
      if (!owner.rowCount) throw new HttpError(404, "SALON_NOT_FOUND", "Your salon could not be found");
      const result = await client.query(
        `SELECT ep.id, ep.branch_id AS "branchId", u.display_name AS "displayName", u.phone_e164 AS phone,
                COALESCE(array_agg(DISTINCT bs.service_id) FILTER (WHERE bs.service_id IS NOT NULL), '{}') AS "serviceIds",
                ep.is_active AS "isActive"
         FROM employee_profiles ep JOIN users u ON u.id = ep.user_id
         LEFT JOIN barber_services bs ON bs.employee_id = ep.id
         WHERE ep.salon_id = $1 AND ep.owner_user_id = $2 AND ep.is_active
         GROUP BY ep.id, u.display_name, u.phone_e164
         ORDER BY u.display_name`,
        [salonId, request.auth!.id],
      );
      return result.rows;
    });
    sendSuccess(response, 200, "Salon barbers loaded", { barbers });
  });

  router.post("/salons/:salonId/barbers", async (request, response) => {
    const salonId = parse(uuid, request.params.salonId, "INVALID_SALON_ID");
    const input = parse(createBarberSchema, request.body, "INVALID_BARBER");
    const barber = await withUserSystemTransaction(pool, request.auth!, async (client) => {
      const branch = await client.query(
        `SELECT b.id FROM salon_branches b JOIN salons s ON s.id = b.salon_id
         WHERE b.id = $1 AND s.id = $2 AND s.owner_user_id = $3 AND b.deleted_at IS NULL AND s.deleted_at IS NULL`,
        [input.branchId, salonId, request.auth!.id],
      );
      if (!branch.rowCount) throw new HttpError(404, "BRANCH_NOT_FOUND", "Choose a branch belonging to your salon");
      if (new Set(input.serviceIds).size !== input.serviceIds.length) {
        throw new HttpError(400, "INVALID_SERVICE", "Choose each service only once");
      }
      const services = await client.query(
        "SELECT id FROM services WHERE salon_id = $1 AND branch_id = $2 AND deleted_at IS NULL AND id = ANY($3::uuid[])",
        [salonId, input.branchId, input.serviceIds],
      );
      if (services.rowCount !== input.serviceIds.length) {
        throw new HttpError(400, "INVALID_SERVICE", "Choose services belonging to this salon branch");
      }
      const existing = await client.query("SELECT 1 FROM users WHERE phone_e164 = $1 AND deleted_at IS NULL", [input.phone]);
      if (existing.rowCount) throw new HttpError(409, "BARBER_PHONE_IN_USE", "This phone number already belongs to an account");
      const user = await client.query<{ id: string }>(
        `INSERT INTO users (phone_e164, display_name, primary_role)
         VALUES ($1, $2, 'barber') RETURNING id`,
        [input.phone, input.displayName],
      );
      const profile = await client.query<{ id: string }>(
        `INSERT INTO employee_profiles (user_id, salon_id, branch_id, owner_user_id, job_title, activated_at)
         VALUES ($1, $2, $3, $4, 'Barber', now()) RETURNING id`,
        [user.rows[0]!.id, salonId, input.branchId, request.auth!.id],
      );
      const employeeId = profile.rows[0]!.id;
      await client.query(
        "INSERT INTO barber_services (employee_id, service_id) SELECT $1, item.service_id FROM unnest($2::uuid[]) AS item(service_id)",
        [employeeId, input.serviceIds],
      );
      for (const day of input.schedule) {
        if (!day.isAvailable) continue;
        await client.query(
          `INSERT INTO barber_schedules (employee_id, day_of_week, starts_at, ends_at, is_available)
           VALUES ($1, $2, $3, $4, true)`,
          [employeeId, day.dayOfWeek, day.startsAt, day.endsAt],
        );
      }
      return {
        id: employeeId,
        userId: user.rows[0]!.id,
        branchId: input.branchId,
        displayName: input.displayName,
        phone: input.phone,
        serviceIds: input.serviceIds,
      };
    });
    sendSuccess(response, 201, "Barber added", barber);
  });

  router.post(
    "/salons/:salonId/image",
    express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "5mb" }),
    async (request, response) => {
      const salonId = parse(uuid, request.params.salonId, "INVALID_SALON_ID");
      if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
        throw new HttpError(400, "IMAGE_REQUIRED", "Select an image to upload");
      }
      const extension = imageExtension(request.body);
      const imageName = `${randomUUID()}${extension}`;
      const imageDirectory = resolve(config.UPLOADS_DIR, "salons");
      const imagePath = resolve(imageDirectory, imageName);
      await withUserSystemTransaction(pool, request.auth!, async (client) => {
        const ownedSalon = await client.query(
          "SELECT id FROM salons WHERE id = $1 AND owner_user_id = $2 AND deleted_at IS NULL",
          [salonId, request.auth!.id],
        );
        if (!ownedSalon.rowCount) throw new HttpError(404, "SALON_NOT_FOUND", "Your salon could not be found");
        await mkdir(imageDirectory, { recursive: true });
        await writeFile(imagePath, request.body, { flag: "wx" });
        try {
          await client.query("UPDATE salons SET image_url = $3, updated_at = now() WHERE id = $1 AND owner_user_id = $2", [
            salonId, request.auth!.id, `/uploads/salons/${imageName}`,
          ]);
        } catch (error) {
          await unlink(imagePath);
          throw error;
        }
      });
      sendSuccess(response, 200, "Salon image uploaded", { imageUrl: `/uploads/salons/${imageName}` });
    },
  );

  return router;
}
