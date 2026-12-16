import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { AuthenticatedUser } from "../../http/auth-context.js";
import { HttpError } from "../../http/errors.js";
import { withUserSystemTransaction } from "../../db/transactions.js";
import {
  findAvailableSlots,
  loadBookingServices,
  lockAvailableChair,
  type BookingServiceSelection,
} from "./availability.js";

export interface CreateBookingInput {
  salonId: string;
  branchId: string;
  serviceIds: string[];
  barberId: string | null;
  startsAt: Date;
}

export interface BookingDetail {
  id: string;
  reference: string;
  status: string;
  salonId: string;
  salonName: string;
  salonSlug: string;
  branchId: string;
  branchName: string;
  branchTimezone: string;
  barberId: string | null;
  barberName: string | null;
  chairId: string | null;
  startsAt: string | null;
  endsAt: string | null;
  totalPrice: number;
  currency: string;
  totalDurationMinutes: number;
  cancellationReason: string | null;
  createdAt: string;
  services: Array<{
    id: string | null;
    name: string;
    category: string;
    description: string;
    price: number;
    durationMinutes: number;
    bufferMinutes: number;
  }>;
}

interface BookingDetailRow {
  id: string;
  reference: string;
  status: string;
  salon_id: string;
  salon_name: string;
  salon_slug: string;
  branch_id: string;
  branch_name: string;
  branch_timezone: string;
  assigned_employee_id: string | null;
  barber_name: string | null;
  chair_id: string | null;
  scheduled_start_at: Date | null;
  scheduled_end_at: Date | null;
  total_price: string;
  currency: string;
  total_duration_minutes: number;
  cancellation_reason: string | null;
  created_at: Date;
  services: Array<{
    id: string | null;
    name: string;
    category: string;
    description: string;
    price: string | number;
    durationMinutes: number;
    bufferMinutes: number;
  }>;
  total_count?: string;
}

interface LockedBookingRow {
  id: string;
  customer_user_id: string;
  salon_id: string;
  branch_id: string;
  assigned_employee_id: string | null;
  scheduled_start_at: Date | null;
  scheduled_end_at: Date | null;
  resource_reserved_until: Date | null;
  status: string;
  database_now: Date;
  total_price: string;
  currency: string;
  total_duration_minutes: number;
}

function requestFingerprint(input: CreateBookingInput) {
  return createHash("sha256")
    .update(JSON.stringify({
      salonId: input.salonId,
      branchId: input.branchId,
      serviceIds: [...input.serviceIds].sort(),
      barberId: input.barberId,
      startsAt: input.startsAt.toISOString(),
    }))
    .digest("hex");
}

function mapBooking(row: BookingDetailRow): BookingDetail {
  return {
    id: row.id,
    reference: row.reference,
    status: row.status,
    salonId: row.salon_id,
    salonName: row.salon_name,
    salonSlug: row.salon_slug,
    branchId: row.branch_id,
    branchName: row.branch_name,
    branchTimezone: row.branch_timezone,
    barberId: row.assigned_employee_id,
    barberName: row.barber_name,
    chairId: row.chair_id,
    startsAt: row.scheduled_start_at?.toISOString() ?? null,
    endsAt: row.scheduled_end_at?.toISOString() ?? null,
    totalPrice: Number(row.total_price),
    currency: row.currency,
    totalDurationMinutes: row.total_duration_minutes,
    cancellationReason: row.cancellation_reason,
    createdAt: row.created_at.toISOString(),
    services: row.services.map((service) => ({
      id: service.id,
      name: service.name,
      category: service.category,
      description: service.description,
      price: Number(service.price),
      durationMinutes: service.durationMinutes,
      bufferMinutes: service.bufferMinutes,
    })),
  };
}

async function getBookingDetail(client: PoolClient, bookingId: string, ownerUserId?: string, customerUserId?: string) {
  const result = await client.query<BookingDetailRow>(
    `SELECT b.id, b.reference, b.status, b.salon_id, s.name AS salon_name, s.slug AS salon_slug,
            b.branch_id, branch.name AS branch_name, branch.timezone AS branch_timezone, b.assigned_employee_id,
            barber.display_name AS barber_name, b.chair_id, b.scheduled_start_at,
            b.scheduled_end_at, b.total_price, b.currency, b.total_duration_minutes,
            b.cancellation_reason, b.created_at,
            COALESCE(
              jsonb_agg(jsonb_build_object(
                'id', bs.service_id,
                'name', bs.service_name_snapshot,
                'category', bs.service_category_snapshot,
                'description', bs.service_description_snapshot,
                'price', bs.price_snapshot,
                'durationMinutes', bs.duration_snapshot_minutes,
                'bufferMinutes', bs.buffer_snapshot_minutes
              ) ORDER BY bs.service_name_snapshot) FILTER (WHERE bs.booking_id IS NOT NULL),
              '[]'::jsonb
            ) AS services
     FROM bookings b
     JOIN salons s ON s.id = b.salon_id
     JOIN salon_branches branch ON branch.id = b.branch_id
     LEFT JOIN employee_profiles ep ON ep.id = b.assigned_employee_id
     LEFT JOIN users barber ON barber.id = ep.user_id
     LEFT JOIN booking_services bs ON bs.booking_id = b.id
     WHERE b.id = $1
       AND ($2::uuid IS NULL OR s.owner_user_id = $2)
       AND ($3::uuid IS NULL OR b.customer_user_id = $3)
     GROUP BY b.id, s.name, s.slug, branch.name, branch.timezone, barber.display_name`,
    [bookingId, ownerUserId ?? null, customerUserId ?? null],
  );
  const row = result.rows[0];
  return row ? mapBooking(row) : undefined;
}

export async function getOwnerBookingDetail(pool: Pool, user: AuthenticatedUser, bookingId: string) {
  return withUserSystemTransaction(pool, user, async (client) => {
    const booking = await getBookingDetail(client, bookingId, user.id);
    if (!booking) throw new HttpError(404, "BOOKING_NOT_FOUND", "The booking could not be found");
    return booking;
  });
}

async function insertBookingEvent(
  client: PoolClient,
  bookingId: string,
  actorUserId: string,
  previousStatus: string | null,
  newStatus: string,
  eventType: string,
  reason?: string | null,
) {
  await client.query(
    `INSERT INTO booking_events (booking_id, actor_user_id, previous_status, new_status, event_type, reason)
     VALUES ($1, $2, $3::booking_status, $4::booking_status, $5, $6)`,
    [bookingId, actorUserId, previousStatus, newStatus, eventType, reason ?? null],
  );
}

async function insertNotification(
  client: PoolClient,
  userId: string,
  bookingId: string,
  type: string,
  title: string,
  message: string,
  scheduledAt?: Date | null,
) {
  await client.query("SELECT set_config('app.system', 'true', true)");
  await client.query(
    `INSERT INTO notifications (user_id, type, channel, dedupe_key, payload, scheduled_at)
     VALUES ($1, $2, 'in_app', $3, $4::jsonb, $5)
     ON CONFLICT (user_id, channel, dedupe_key) DO NOTHING`,
    [
      userId,
      type,
      `booking:${bookingId}:${type}${scheduledAt ? `:${scheduledAt.toISOString()}` : ""}`,
      JSON.stringify({ bookingId, title, message }),
      scheduledAt ?? null,
    ],
  );
}

async function scheduleReminder(client: PoolClient, booking: LockedBookingRow) {
  if (!booking.scheduled_start_at) return;
  const scheduledAt = new Date(Math.max(Date.now(), booking.scheduled_start_at.getTime() - 24 * 60 * 60 * 1000));
  await insertNotification(
    client,
    booking.customer_user_id,
    booking.id,
    "booking_reminder",
    "Your TrimTime appointment is coming up",
    "Your salon appointment is scheduled within the next day.",
    scheduledAt,
  );
}

async function clearQueuedReminders(client: PoolClient, userId: string, bookingId: string) {
  await client.query(
    `UPDATE notifications
     SET scheduled_at = NULL
     WHERE user_id = $1 AND channel = 'in_app' AND type = 'booking_reminder'
       AND dedupe_key LIKE $2 AND delivery_status = 'queued'`,
    [userId, `booking:${bookingId}:booking_reminder:%`],
  );
}

async function localDateForStart(client: PoolClient, branchId: string, startsAt: Date) {
  const result = await client.query<{ local_date: string }>(
    `SELECT ($2::timestamptz AT TIME ZONE timezone)::date::text AS local_date
     FROM salon_branches
     WHERE id = $1`,
    [branchId, startsAt],
  );
  const date = result.rows[0]?.local_date;
  if (!date) throw new HttpError(404, "SALON_BRANCH_NOT_FOUND", "This salon branch is not available");
  return date;
}

async function findIdempotentBooking(
  client: PoolClient,
  userId: string,
  idempotencyKey: string,
  fingerprint: string,
) {
  const result = await client.query<{ id: string; request_fingerprint: string }>(
    `SELECT id, request_fingerprint
     FROM bookings
     WHERE customer_user_id = $1 AND idempotency_key = $2`,
    [userId, idempotencyKey],
  );
  const existing = result.rows[0];
  if (!existing) return undefined;
  if (existing.request_fingerprint !== fingerprint) {
    throw new HttpError(409, "IDEMPOTENCY_KEY_REUSED", "This idempotency key was already used for a different booking");
  }
  const booking = await getBookingDetail(client, existing.id);
  if (!booking) throw new HttpError(404, "BOOKING_NOT_FOUND", "The booking could not be found");
  return booking;
}

export async function createCustomerBooking(
  pool: Pool,
  user: AuthenticatedUser,
  input: CreateBookingInput,
  idempotencyKey: string,
) {
  const fingerprint = requestFingerprint(input);
  try {
    return await withUserSystemTransaction(pool, user, async (client) => {
    const existing = await findIdempotentBooking(client, user.id, idempotencyKey, fingerprint);
    if (existing) return existing;

    await loadBookingServices(client, input.salonId, input.branchId, input.serviceIds);
    const date = await localDateForStart(client, input.branchId, input.startsAt);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`booking-branch:${input.branchId}`]);
    const retried = await findIdempotentBooking(client, user.id, idempotencyKey, fingerprint);
    if (retried) return retried;

    const availability = await findAvailableSlots(client, {
      salonId: input.salonId,
      branchId: input.branchId,
      date,
      serviceIds: input.serviceIds,
      barberId: input.barberId,
      startsAt: input.startsAt,
    });
    if (!availability.slots.length) {
      throw new HttpError(409, "SLOT_UNAVAILABLE", "This appointment slot is no longer available");
    }

    let reserved: { barberId: string; chairId: string; startsAt: Date; endsAt: Date; resourceReservedUntil: Date } | undefined;
    for (const slot of availability.slots) {
      const lockedBarber = await client.query<{ id: string }>(
        "SELECT id FROM employee_profiles WHERE id = $1 FOR UPDATE SKIP LOCKED",
        [slot.barberId],
      );
      if (!lockedBarber.rows[0]) continue;
      const chairId = await lockAvailableChair(
        client,
        input.branchId,
        slot.barberId,
        slot.startsAt,
        slot.resourceReservedUntil,
      );
      if (chairId) {
        reserved = { ...slot, chairId };
        break;
      }
    }
    if (!reserved) throw new HttpError(409, "SLOT_UNAVAILABLE", "No barber and chair are available for this slot");

    const selection = availability.selection;
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO bookings (
         reference, customer_user_id, salon_id, branch_id, mode, status,
         assigned_employee_id, chair_id, scheduled_start_at, scheduled_end_at,
         resource_reserved_until, currency, total_price, total_duration_minutes,
         idempotency_key, request_fingerprint
       )
       VALUES ($1, $2, $3, $4, 'appointment', 'pending', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (customer_user_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [
        `TT-${randomUUID().replaceAll("-", "").toUpperCase()}`,
        user.id,
        input.salonId,
        input.branchId,
        reserved.barberId,
        reserved.chairId,
        reserved.startsAt,
        reserved.endsAt,
        reserved.resourceReservedUntil,
        selection.currency,
        selection.totalPrice,
        selection.totalDurationMinutes,
        idempotencyKey,
        fingerprint,
      ],
    );
    if (!inserted.rows[0]) {
      const duplicate = await client.query<{ id: string; request_fingerprint: string }>(
        `SELECT id, request_fingerprint
         FROM bookings
         WHERE customer_user_id = $1 AND idempotency_key = $2`,
        [user.id, idempotencyKey],
      );
      if (duplicate.rows[0]?.request_fingerprint !== fingerprint) {
        throw new HttpError(409, "IDEMPOTENCY_KEY_REUSED", "This idempotency key was already used for a different booking");
      }
      if (!duplicate.rows[0]) throw new HttpError(409, "BOOKING_CREATION_CONFLICT", "The booking could not be created");
      const booking = await getBookingDetail(client, duplicate.rows[0].id);
      if (!booking) throw new HttpError(404, "BOOKING_NOT_FOUND", "The booking could not be found");
      return booking;
    }

    const bookingId = inserted.rows[0].id;
    for (const service of selection.services) {
      await client.query(
        `INSERT INTO booking_services (
           booking_id, service_id, service_name_snapshot, service_category_snapshot,
           service_description_snapshot, price_snapshot, duration_snapshot_minutes, buffer_snapshot_minutes
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          bookingId,
          service.id,
          service.name,
          service.category,
          service.description,
          service.price,
          service.durationMinutes,
          service.bufferMinutes,
        ],
      );
    }
    await insertBookingEvent(client, bookingId, user.id, null, "pending", "created");

    const booking = await getBookingDetail(client, bookingId);
    if (!booking) throw new HttpError(500, "BOOKING_CREATION_FAILED", "The booking confirmation could not be loaded");
    return booking;
    });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23P01") {
      throw new HttpError(409, "SLOT_UNAVAILABLE", "This appointment slot is no longer available");
    }
    throw error;
  }
}

export async function listBookings(
  pool: Pool,
  user: AuthenticatedUser,
  filters: {
    status?: string;
    from?: Date;
    to?: Date;
    salonId?: string;
    branchId?: string;
    page: number;
    pageSize: number;
  },
  owner = false,
) {
  const transaction = withUserSystemTransaction;
  return transaction(pool, user, async (client) => {
    const where = owner
      ? "s.owner_user_id = $1"
      : "b.customer_user_id = $1";
    const filtersResult = await client.query<BookingDetailRow>(
      `SELECT b.id, b.reference, b.status, b.salon_id, s.name AS salon_name,
              b.branch_id, branch.name AS branch_name, b.assigned_employee_id,
              barber.display_name AS barber_name, b.chair_id, b.scheduled_start_at,
              b.scheduled_end_at, b.total_price, b.currency, b.total_duration_minutes,
              b.cancellation_reason, b.created_at,
              COALESCE(
                jsonb_agg(jsonb_build_object(
                  'id', bs.service_id,
                  'name', bs.service_name_snapshot,
                  'category', bs.service_category_snapshot,
                  'description', bs.service_description_snapshot,
                  'price', bs.price_snapshot,
                  'durationMinutes', bs.duration_snapshot_minutes,
                  'bufferMinutes', bs.buffer_snapshot_minutes
                ) ORDER BY bs.service_name_snapshot) FILTER (WHERE bs.booking_id IS NOT NULL),
                '[]'::jsonb
              ) AS services,
              count(*) OVER () AS total_count
       FROM bookings b
       JOIN salons s ON s.id = b.salon_id
       JOIN salon_branches branch ON branch.id = b.branch_id
       LEFT JOIN employee_profiles ep ON ep.id = b.assigned_employee_id
       LEFT JOIN users barber ON barber.id = ep.user_id
       LEFT JOIN booking_services bs ON bs.booking_id = b.id
       WHERE ${where}
         AND ($2::booking_status IS NULL OR b.status = $2::booking_status)
         AND ($3::timestamptz IS NULL OR b.scheduled_start_at >= $3)
         AND ($4::timestamptz IS NULL OR b.scheduled_start_at < $4)
         AND ($5::uuid IS NULL OR b.salon_id = $5)
         AND ($6::uuid IS NULL OR b.branch_id = $6)
       GROUP BY b.id, s.name, branch.name, barber.display_name
       ORDER BY b.scheduled_start_at DESC NULLS LAST, b.created_at DESC
       LIMIT $7 OFFSET $8`,
      [
        user.id,
        filters.status ?? null,
        filters.from ?? null,
        filters.to ?? null,
        filters.salonId ?? null,
        filters.branchId ?? null,
        filters.pageSize,
        (filters.page - 1) * filters.pageSize,
      ],
    );
    const total = Number(filtersResult.rows[0]?.total_count ?? 0);
    return {
      bookings: filtersResult.rows.map(mapBooking),
      pagination: { page: filters.page, pageSize: filters.pageSize, total, pages: Math.ceil(total / filters.pageSize) },
    };
  });
}

export async function getCustomerBooking(pool: Pool, user: AuthenticatedUser, bookingId: string) {
  return withUserSystemTransaction(pool, user, async (client) => {
    const booking = await getBookingDetail(client, bookingId, undefined, user.id);
    if (!booking) throw new HttpError(404, "BOOKING_NOT_FOUND", "The booking could not be found");
    return booking;
  });
}

export async function cancelCustomerBooking(pool: Pool, user: AuthenticatedUser, bookingId: string, reason: string) {
  return withUserSystemTransaction(pool, user, async (client) => {
    const result = await client.query<LockedBookingRow>(
      `SELECT id, customer_user_id, salon_id, branch_id, assigned_employee_id,
              scheduled_start_at, scheduled_end_at, resource_reserved_until,
              status, now() AS database_now, total_price, currency, total_duration_minutes
       FROM bookings
       WHERE id = $1 AND customer_user_id = $2
       FOR UPDATE`,
      [bookingId, user.id],
    );
    const booking = result.rows[0];
    if (!booking) throw new HttpError(404, "BOOKING_NOT_FOUND", "The booking could not be found");
    if (!["pending", "confirmed", "rescheduled"].includes(booking.status)
        || !booking.scheduled_start_at || booking.scheduled_start_at <= booking.database_now) {
      throw new HttpError(409, "BOOKING_CANNOT_BE_CANCELLED", "This booking can no longer be cancelled");
    }

    await client.query(
      `UPDATE bookings
       SET status = 'cancelled', cancellation_reason = $2, cancelled_at = now(), updated_at = now()
       WHERE id = $1`,
      [bookingId, reason],
    );
    await insertBookingEvent(client, bookingId, user.id, booking.status, "cancelled", "cancelled", reason);
    await clearQueuedReminders(client, booking.customer_user_id, bookingId);
    await insertNotification(
      client,
      booking.customer_user_id,
      bookingId,
      "booking_cancelled",
      "Appointment cancelled",
      "Your salon appointment has been cancelled.",
    );
    const updated = await getBookingDetail(client, bookingId);
    if (!updated) throw new HttpError(404, "BOOKING_NOT_FOUND", "The booking could not be found");
    return updated;
  });
}

export async function rescheduleCustomerBooking(
  pool: Pool,
  user: AuthenticatedUser,
  bookingId: string,
  startsAt: Date,
  barberId?: string | null,
) {
  try {
    return await withUserSystemTransaction(pool, user, async (client) => {
    const result = await client.query<LockedBookingRow>(
      `SELECT id, customer_user_id, salon_id, branch_id, assigned_employee_id,
              scheduled_start_at, scheduled_end_at, resource_reserved_until,
              status, now() AS database_now, total_price, currency, total_duration_minutes
       FROM bookings
       WHERE id = $1 AND customer_user_id = $2
       FOR UPDATE`,
      [bookingId, user.id],
    );
    const booking = result.rows[0];
    if (!booking) throw new HttpError(404, "BOOKING_NOT_FOUND", "The booking could not be found");
    if (!["pending", "confirmed", "rescheduled"].includes(booking.status)
        || !booking.scheduled_start_at || booking.scheduled_start_at <= booking.database_now) {
      throw new HttpError(409, "BOOKING_CANNOT_BE_RESCHEDULED", "This booking can no longer be rescheduled");
    }

    const serviceRows = await client.query<{
      service_id: string;
      service_name_snapshot: string;
      service_category_snapshot: string;
      service_description_snapshot: string;
      price_snapshot: string;
      duration_snapshot_minutes: number;
      buffer_snapshot_minutes: number;
    }>(
      `SELECT service_id, service_name_snapshot, service_category_snapshot, service_description_snapshot,
              price_snapshot, duration_snapshot_minutes, buffer_snapshot_minutes
       FROM booking_services
       WHERE booking_id = $1
       ORDER BY service_name_snapshot`,
      [bookingId],
    );
    const serviceIds = serviceRows.rows.map((service) => service.service_id).filter((id): id is string => id !== null);
    if (serviceIds.length !== serviceRows.rows.length || !serviceIds.length) {
      throw new HttpError(409, "BOOKING_SERVICES_UNAVAILABLE", "This booking's services are no longer available to reschedule");
    }

    const branchDate = await localDateForStart(client, booking.branch_id, startsAt);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`booking-branch:${booking.branch_id}`]);
    const selectionOverride: BookingServiceSelection = {
      services: serviceRows.rows.map((service) => ({
        id: service.service_id!,
        name: service.service_name_snapshot,
        category: service.service_category_snapshot,
        description: service.service_description_snapshot,
        price: service.price_snapshot,
        currency: booking.currency,
        durationMinutes: service.duration_snapshot_minutes,
        bufferMinutes: service.buffer_snapshot_minutes,
      })),
      currency: booking.currency,
      totalPrice: booking.total_price,
      totalDurationMinutes: booking.total_duration_minutes,
      reservedDurationMinutes: serviceRows.rows.reduce(
        (total, service) => total + service.duration_snapshot_minutes + service.buffer_snapshot_minutes,
        0,
      ),
    };
    const availability = await findAvailableSlots(client, {
      salonId: booking.salon_id,
      branchId: booking.branch_id,
      date: branchDate,
      serviceIds,
      barberId: barberId ?? null,
      startsAt,
      excludeBookingId: bookingId,
      selectionOverride,
    });
    if (!availability.slots.length) {
      throw new HttpError(409, "SLOT_UNAVAILABLE", "This appointment slot is no longer available");
    }

    let reserved: { barberId: string; chairId: string; startsAt: Date; endsAt: Date; resourceReservedUntil: Date } | undefined;
    for (const slot of availability.slots) {
      const lockedBarber = await client.query<{ id: string }>(
        "SELECT id FROM employee_profiles WHERE id = $1 FOR UPDATE SKIP LOCKED",
        [slot.barberId],
      );
      if (!lockedBarber.rows[0]) continue;
      const chairId = await lockAvailableChair(
        client,
        booking.branch_id,
        slot.barberId,
        slot.startsAt,
        slot.resourceReservedUntil,
      );
      if (chairId) {
        reserved = { ...slot, chairId };
        break;
      }
    }
    if (!reserved) throw new HttpError(409, "SLOT_UNAVAILABLE", "No barber and chair are available for this slot");

    await client.query(
      `UPDATE bookings
       SET status = 'rescheduled', assigned_employee_id = $2, chair_id = $3,
           scheduled_start_at = $4, scheduled_end_at = $5, resource_reserved_until = $6,
           updated_at = now()
       WHERE id = $1`,
      [bookingId, reserved.barberId, reserved.chairId, reserved.startsAt, reserved.endsAt, reserved.resourceReservedUntil],
    );
    await insertBookingEvent(client, bookingId, user.id, booking.status, "rescheduled", "rescheduled");
    await clearQueuedReminders(client, booking.customer_user_id, bookingId);
    await insertNotification(
      client,
      booking.customer_user_id,
      bookingId,
      "booking_rescheduled",
      "Appointment rescheduled",
      "Your salon appointment has been rescheduled.",
    );

    const updated = await getBookingDetail(client, bookingId);
    if (!updated) throw new HttpError(404, "BOOKING_NOT_FOUND", "The booking could not be found");
    return updated;
    });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23P01") {
      throw new HttpError(409, "SLOT_UNAVAILABLE", "This appointment slot is no longer available");
    }
    throw error;
  }
}

export async function transitionOwnerBooking(
  pool: Pool,
  user: AuthenticatedUser,
  bookingId: string,
  action: "confirm" | "cancel" | "complete" | "no_show",
  reason?: string,
) {
  return withUserSystemTransaction(pool, user, async (client) => {
    const result = await client.query<LockedBookingRow>(
      `SELECT b.id, b.customer_user_id, b.salon_id, b.branch_id, b.assigned_employee_id,
              b.scheduled_start_at, b.scheduled_end_at, b.resource_reserved_until,
              b.status, now() AS database_now, b.total_price, b.currency, b.total_duration_minutes
       FROM bookings b
       JOIN salons s ON s.id = b.salon_id
       WHERE b.id = $1 AND s.owner_user_id = $2
       FOR UPDATE OF b`,
      [bookingId, user.id],
    );
    const booking = result.rows[0];
    if (!booking) throw new HttpError(404, "BOOKING_NOT_FOUND", "The booking could not be found");

    const transitions: Record<typeof action, { allowed: string[]; status: string; event: string }> = {
      confirm: { allowed: ["pending", "rescheduled"], status: "confirmed", event: "confirmed" },
      cancel: { allowed: ["pending", "confirmed", "rescheduled"], status: "cancelled", event: "cancelled" },
      complete: { allowed: ["confirmed"], status: "completed", event: "completed" },
      no_show: { allowed: ["confirmed"], status: "no_show", event: "no_show" },
    };
    const transition = transitions[action];
    if (!transition.allowed.includes(booking.status)) {
      throw new HttpError(409, "BOOKING_STATUS_CONFLICT", `A ${booking.status} booking cannot be ${action}ed`);
    }
    if (action === "cancel" && booking.scheduled_start_at && booking.scheduled_start_at <= booking.database_now) {
      throw new HttpError(409, "BOOKING_STATUS_CONFLICT", "A started appointment cannot be cancelled");
    }
    if ((action === "complete" || action === "no_show")
        && (!booking.scheduled_start_at || booking.scheduled_start_at > booking.database_now)) {
      throw new HttpError(409, "BOOKING_STATUS_CONFLICT", "A future appointment cannot be marked complete or absent");
    }

    await client.query(
      `UPDATE bookings
       SET status = $2::booking_status,
           cancellation_reason = CASE WHEN $2 = 'cancelled' THEN $3 ELSE cancellation_reason END,
           cancelled_at = CASE WHEN $2 = 'cancelled' THEN now() ELSE cancelled_at END,
           updated_at = now()
       WHERE id = $1`,
      [bookingId, transition.status, action === "cancel" ? reason ?? "Cancelled by salon" : null],
    );
    await insertBookingEvent(
      client,
      bookingId,
      user.id,
      booking.status,
      transition.status,
      transition.event,
      action === "cancel" ? reason ?? "Cancelled by salon" : null,
    );

    if (action === "confirm") {
      await scheduleReminder(client, { ...booking, status: transition.status });
      await insertNotification(
        client,
        booking.customer_user_id,
        bookingId,
        "booking_confirmed",
        "Appointment confirmed",
        "Your salon has confirmed your appointment.",
      );
    } else if (action === "cancel") {
      await clearQueuedReminders(client, booking.customer_user_id, bookingId);
      await insertNotification(
        client,
        booking.customer_user_id,
        bookingId,
        "booking_cancelled",
        "Appointment cancelled",
        "Your salon has cancelled your appointment.",
      );
    }

    const updated = await getBookingDetail(client, bookingId, user.id);
    if (!updated) throw new HttpError(404, "BOOKING_NOT_FOUND", "The booking could not be found");
    return updated;
  });
}

export async function createOwnerAvailabilityException(
  pool: Pool,
  user: AuthenticatedUser,
  input: { branchId: string; startsAt: Date; endsAt: Date; reason: string },
) {
  return withUserSystemTransaction(pool, user, async (client) => {
    const branch = await client.query<{ id: string }>(
      `SELECT b.id
       FROM salon_branches b
       JOIN salons s ON s.id = b.salon_id
       WHERE b.id = $1 AND s.owner_user_id = $2 AND b.is_active AND b.deleted_at IS NULL
         AND s.deleted_at IS NULL`,
      [input.branchId, user.id],
    );
    if (!branch.rows[0]) throw new HttpError(404, "SALON_BRANCH_NOT_FOUND", "This salon branch is not available");

    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`booking-branch:${input.branchId}`]);
    const conflicts = await client.query(
      `SELECT 1
       FROM bookings
       WHERE branch_id = $1
         AND status IN ('pending', 'confirmed', 'rescheduled', 'queued', 'called', 'checked_in', 'in_service')
         AND scheduled_start_at < $3
         AND COALESCE(resource_reserved_until, scheduled_end_at) > $2
       LIMIT 1`,
      [input.branchId, input.startsAt, input.endsAt],
    );
    if (conflicts.rows[0]) {
      throw new HttpError(409, "AVAILABILITY_EXCEPTION_CONFLICT", "An active booking overlaps this closure");
    }

    const result = await client.query<{ id: string }>(
      `INSERT INTO salon_availability_exceptions (branch_id, starts_at, ends_at, reason, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [input.branchId, input.startsAt, input.endsAt, input.reason, user.id],
    );
    return { id: result.rows[0]!.id, branchId: input.branchId, startsAt: input.startsAt.toISOString(), endsAt: input.endsAt.toISOString(), reason: input.reason };
  });
}

export async function assertOwnerOwnsSalon(
  client: PoolClient,
  userId: string,
  salonId: string,
  branchId: string,
) {
  const result = await client.query<{ id: string }>(
    `SELECT b.id
     FROM salons s
     JOIN salon_branches b ON b.salon_id = s.id
     WHERE s.id = $1 AND b.id = $2 AND s.owner_user_id = $3
       AND s.deleted_at IS NULL AND b.is_active AND b.deleted_at IS NULL`,
    [salonId, branchId, userId],
  );
  if (!result.rows[0]) throw new HttpError(404, "SALON_BRANCH_NOT_FOUND", "This salon branch is not available");
}

