import { Router } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { HttpError } from "../../http/errors.js";
import { sendSuccess } from "../../http/response.js";

const coordinate = (min: number, max: number) => z.preprocess(
  (value) => value === "" ? Number.NaN : value,
  z.coerce.number().min(min).max(max),
);

const discoveryQuerySchema = z.object({
  q: z.string().trim().min(1).max(100).optional(),
  category: z.string().trim().min(1).max(100).optional(),
  latitude: coordinate(-90, 90).optional(),
  longitude: coordinate(-180, 180).optional(),
  radiusKm: z.coerce.number().min(1).max(50).default(10),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(20),
}).strict().refine(
  ({ latitude, longitude }) => (latitude === undefined) === (longitude === undefined),
  { message: "latitude and longitude must be provided together" },
);

const slugSchema = z.string().min(1).max(180).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const serviceQuerySchema = z.object({ branchId: z.string().uuid().optional() }).strict();

interface SalonSearchRow {
  id: string;
  name: string;
  slug: string;
  description: string;
  image_url: string | null;
  rating: string;
  review_count: string;
  total_count: string;
  branches: Array<{
    id: string;
    name: string;
    addressLine1: string;
    locality: string;
    city: string;
    region: string;
    postalCode: string;
    timezone: string;
    phone: string | null;
    latitude: number | null;
    longitude: number | null;
    distanceMeters: number | null;
    openingHours: Array<{
      dayOfWeek: number;
      isClosed: boolean;
      opensAt: string | null;
      closesAt: string | null;
    }>;
  }>;
}

export function createSalonsRouter(pool: Pool) {
  const router = Router();

  router.get("/", async (request, response) => {
    const parsed = discoveryQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      throw new HttpError(400, "INVALID_QUERY", "Provide a valid salon search");
    }

    const { q, category, latitude, longitude, radiusKm, page, pageSize } = parsed.data;
    const escapedSearch = q?.replace(/[\\%_]/g, "\\$&");
    const result = await pool.query<SalonSearchRow>(
      `WITH branch_results AS (
         SELECT s.id AS salon_id, s.name, s.slug, s.description, s.image_url,
                b.id AS branch_id, b.name AS branch_name, b.phone_e164, b.address_line_1,
                b.locality, b.city, b.region, b.postal_code, b.timezone, b.location,
                CASE WHEN $1::double precision IS NULL OR b.location IS NULL THEN NULL
                     ELSE ST_Distance(
                       b.location,
                       ST_SetSRID(ST_MakePoint($2::double precision, $1::double precision), 4326)::geography
                     )
                END AS distance_meters
         FROM salons s
         JOIN salon_branches b ON b.salon_id = s.id
         WHERE s.verification_status = 'verified' AND s.is_active AND s.deleted_at IS NULL
           AND b.is_active AND b.deleted_at IS NULL
           AND ($1::double precision IS NULL OR ST_DWithin(
             b.location,
             ST_SetSRID(ST_MakePoint($2::double precision, $1::double precision), 4326)::geography,
             $3::double precision
           ))
           AND ($4::text IS NULL OR
             s.name ILIKE $4 ESCAPE '\\' OR b.city ILIKE $4 ESCAPE '\\' OR
             b.locality ILIKE $4 ESCAPE '\\' OR b.postal_code ILIKE $4 ESCAPE '\\' OR EXISTS (
               SELECT 1 FROM services sv
               WHERE sv.salon_id = s.id AND sv.is_active AND sv.deleted_at IS NULL
                 AND sv.name ILIKE $4 ESCAPE '\\'
             ))
           AND ($7::text IS NULL OR EXISTS (
             SELECT 1 FROM services category_service
             WHERE category_service.salon_id = s.id AND category_service.is_active
               AND category_service.deleted_at IS NULL AND category_service.category ILIKE $7 ESCAPE '\\'
           ))
       ),
       review_stats AS (
         SELECT salon_id, round(avg(rating)::numeric, 1) AS rating, count(*) AS review_count
         FROM reviews
         WHERE status = 'published'
         GROUP BY salon_id
       ),
       salon_results AS (
         SELECT br.salon_id AS id, br.name, br.slug, br.description, br.image_url,
                COALESCE(rs.rating, 0)::numeric AS rating,
                COALESCE(rs.review_count, 0)::bigint AS review_count,
                min(br.distance_meters) AS nearest_distance,
                jsonb_agg(
                  jsonb_build_object(
                    'id', br.branch_id,
                    'name', br.branch_name,
                    'phone', br.phone_e164,
                    'addressLine1', br.address_line_1,
                    'locality', br.locality,
                    'city', br.city,
                    'region', br.region,
                    'postalCode', br.postal_code,
                    'timezone', br.timezone,
                    'latitude', ST_Y(br.location::geometry),
                    'longitude', ST_X(br.location::geometry),
                    'distanceMeters', round(br.distance_meters)::integer,
                    'openingHours', (
                      SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'dayOfWeek', h.day_of_week,
                        'isClosed', h.is_closed,
                        'opensAt', CASE WHEN h.opens_at IS NULL THEN NULL ELSE to_char(h.opens_at, 'HH24:MI') END,
                        'closesAt', CASE WHEN h.closes_at IS NULL THEN NULL ELSE to_char(h.closes_at, 'HH24:MI') END
                      ) ORDER BY h.day_of_week), '[]'::jsonb)
                      FROM salon_business_hours h WHERE h.branch_id = br.branch_id
                    )
                  ) ORDER BY br.distance_meters NULLS LAST, br.branch_id
                ) AS branches,
                count(*) OVER () AS total_count
         FROM branch_results br
         LEFT JOIN review_stats rs ON rs.salon_id = br.salon_id
         GROUP BY br.salon_id, br.name, br.slug, br.description, br.image_url, rs.rating, rs.review_count
       )
       SELECT id, name, slug, description, image_url, rating, review_count, total_count, branches
       FROM salon_results
       ORDER BY nearest_distance NULLS LAST, lower(name), id
       LIMIT $5 OFFSET $6`,
      [
        latitude ?? null,
        longitude ?? null,
        radiusKm * 1000,
        escapedSearch ? `%${escapedSearch}%` : null,
        pageSize,
        (page - 1) * pageSize,
        category ? `%${category.replace(/[\\%_]/g, "\\$&")}%` : null,
      ],
    );

    const total = Number(result.rows[0]?.total_count ?? 0);
    sendSuccess(response, 200, "Salons loaded", {
      salons: result.rows.map((salon) => ({
        id: salon.id,
        name: salon.name,
        slug: salon.slug,
        description: salon.description,
        imageUrl: salon.image_url,
        rating: Number(salon.rating),
        reviewCount: Number(salon.review_count),
        branches: salon.branches,
      })),
      pagination: { page, pageSize, total, pages: Math.ceil(total / pageSize) },
    });
  });

  router.get("/:slug/services", async (request, response) => {
    const slug = slugSchema.safeParse(request.params.slug);
    const query = serviceQuerySchema.safeParse(request.query);
    if (!slug.success || !query.success) {
      throw new HttpError(400, "INVALID_QUERY", "Provide a valid salon and branch");
    }

    const result = await pool.query<{
      id: string;
      branch_id: string;
      branch_name: string;
      name: string;
      category: string;
      description: string;
      price: string;
      currency: string;
      duration_minutes: number;
      buffer_minutes: number;
    }>(
      `SELECT sv.id, sv.branch_id, b.name AS branch_name, sv.name, sv.category,
              sv.description, sv.price, sv.currency, sv.duration_minutes, sv.buffer_minutes
       FROM services sv
       JOIN salons s ON s.id = sv.salon_id
       JOIN salon_branches b ON b.id = sv.branch_id
       WHERE s.slug = $1 AND s.verification_status = 'verified' AND s.is_active
         AND s.deleted_at IS NULL AND sv.is_active AND sv.deleted_at IS NULL
         AND b.is_active AND b.deleted_at IS NULL
         AND ($2::uuid IS NULL OR sv.branch_id = $2)
       ORDER BY b.name, sv.category, sv.name`,
      [slug.data, query.data.branchId ?? null],
    );

    sendSuccess(response, 200, "Services loaded", {
      services: result.rows.map((service) => ({
        id: service.id,
        branchId: service.branch_id,
        branchName: service.branch_name,
        name: service.name,
        category: service.category,
        description: service.description,
        price: Number(service.price),
        currency: service.currency,
        durationMinutes: service.duration_minutes,
        bufferMinutes: service.buffer_minutes,
      })),
    });
  });

  router.get("/:slug", async (request, response) => {
    const slug = slugSchema.safeParse(request.params.slug);
    if (!slug.success) throw new HttpError(400, "INVALID_SALON", "Provide a valid salon slug");

    const result = await pool.query<{
      id: string;
      name: string;
      slug: string;
      description: string;
      image_url: string | null;
      rating: string;
      review_count: string;
      branches: SalonSearchRow["branches"];
    }>(
      `WITH review_stats AS (
         SELECT salon_id, round(avg(rating)::numeric, 1) AS rating, count(*) AS review_count
         FROM reviews
         WHERE status = 'published'
         GROUP BY salon_id
       )
       SELECT s.id, s.name, s.slug, s.description, s.image_url,
              COALESCE(rs.rating, 0)::numeric AS rating,
              COALESCE(rs.review_count, 0)::bigint AS review_count,
              COALESCE(
                jsonb_agg(
                  jsonb_build_object(
                    'id', b.id,
                    'name', b.name,
                    'phone', b.phone_e164,
                    'addressLine1', b.address_line_1,
                    'locality', b.locality,
                    'city', b.city,
                    'region', b.region,
                    'postalCode', b.postal_code,
                    'timezone', b.timezone,
                    'latitude', ST_Y(b.location::geometry),
                    'longitude', ST_X(b.location::geometry),
                    'distanceMeters', NULL,
                    'openingHours', (
                      SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'dayOfWeek', h.day_of_week,
                        'isClosed', h.is_closed,
                        'opensAt', CASE WHEN h.opens_at IS NULL THEN NULL ELSE to_char(h.opens_at, 'HH24:MI') END,
                        'closesAt', CASE WHEN h.closes_at IS NULL THEN NULL ELSE to_char(h.closes_at, 'HH24:MI') END
                      ) ORDER BY h.day_of_week), '[]'::jsonb)
                      FROM salon_business_hours h WHERE h.branch_id = b.id
                    )
                  ) ORDER BY b.name
                ) FILTER (WHERE b.id IS NOT NULL),
                '[]'::jsonb
              ) AS branches
       FROM salons s
       LEFT JOIN salon_branches b ON b.salon_id = s.id AND b.is_active AND b.deleted_at IS NULL
       LEFT JOIN review_stats rs ON rs.salon_id = s.id
       WHERE s.slug = $1 AND s.verification_status = 'verified'
         AND s.is_active AND s.deleted_at IS NULL
       GROUP BY s.id, rs.rating, rs.review_count`,
      [slug.data],
    );
    const salon = result.rows[0];
    if (!salon) throw new HttpError(404, "SALON_NOT_FOUND", "This salon is not available");

    sendSuccess(response, 200, "Salon loaded", {
      id: salon.id,
      name: salon.name,
      slug: salon.slug,
      description: salon.description,
      imageUrl: salon.image_url,
      rating: Number(salon.rating),
      reviewCount: Number(salon.review_count),
      branches: salon.branches,
    });
  });

  return router;
}
