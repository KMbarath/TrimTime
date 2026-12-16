import { Router, type Request, type Response } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { withSystemTransaction, withUserSystemTransaction } from "../../db/transactions.js";
import { requireRoles } from "../../http/authenticate.js";
import { HttpError } from "../../http/errors.js";
import { sendSuccess } from "../../http/response.js";
import { findAvailableSlots } from "./availability.js";
import {
  assertOwnerOwnsSalon,
  cancelCustomerBooking,
  createCustomerBooking,
  createOwnerAvailabilityException,
  getCustomerBooking,
  listBookings,
  rescheduleCustomerBooking,
  transitionOwnerBooking,
  getOwnerBookingDetail,
} from "./service.js";

const uuidSchema = z.string().uuid();
const timeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year!, month! - 1, day!));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month! - 1 && parsed.getUTCDate() === day;
});
const statuses = ["pending", "confirmed", "rescheduled", "cancelled", "completed", "no_show", "queued", "called", "checked_in", "in_service"] as const;
const pageSchema = z.coerce.number().int().min(1).max(1000).default(1);
const pageSizeSchema = z.coerce.number().int().min(1).max(50).default(20);

const availabilityQueryFields = z.object({
  branchId: uuidSchema,
  date: dateSchema,
  serviceIds: z.string().min(36).max(8 * 36 + 7),
  barberId: uuidSchema.optional(),
  preferredStartTime: timeSchema.optional(),
  preferredEndTime: timeSchema.optional(),
}).strict();

function refinePreferredTimeRange(
  query: { preferredStartTime?: string | undefined; preferredEndTime?: string | undefined },
  context: z.RefinementCtx,
) {
  if (Boolean(query.preferredStartTime) !== Boolean(query.preferredEndTime)) {
    context.addIssue({
      code: "custom",
      path: ["preferredEndTime"],
      message: "Provide both preferred start and end times",
    });
  } else if (query.preferredStartTime && query.preferredEndTime && query.preferredStartTime >= query.preferredEndTime) {
    context.addIssue({
      code: "custom",
      path: ["preferredEndTime"],
      message: "Preferred end time must be later than preferred start time",
    });
  }
}

function parseServiceIds<T extends { serviceIds: string }>(query: T, context: z.RefinementCtx) {
  const serviceIds = query.serviceIds.split(",");
  if (serviceIds.length > 8 || serviceIds.some((id) => !uuidSchema.safeParse(id).success)
      || new Set(serviceIds).size !== serviceIds.length) {
    context.addIssue({ code: "custom", path: ["serviceIds"], message: "Provide up to eight unique service IDs" });
    return z.NEVER;
  }
  return { ...query, serviceIds };
}

const availabilityQuerySchema = availabilityQueryFields
  .superRefine(refinePreferredTimeRange)
  .transform(parseServiceIds);
const ownerAvailabilityQuerySchema = availabilityQueryFields
  .extend({ salonId: uuidSchema })
  .strict()
  .superRefine(refinePreferredTimeRange)
  .transform(parseServiceIds);

const bookingBodySchema = z.object({
  salonId: uuidSchema,
  branchId: uuidSchema,
  serviceIds: z.array(uuidSchema).min(1).max(8),
  barberId: uuidSchema.nullable().optional(),
  startsAt: z.string().datetime({ offset: true }),
}).strict().superRefine((booking, context) => {
  if (new Set(booking.serviceIds).size !== booking.serviceIds.length) {
    context.addIssue({ code: "custom", path: ["serviceIds"], message: "Service IDs must be unique" });
  }
});

const rescheduleBodySchema = z.object({
  startsAt: z.string().datetime({ offset: true }),
  barberId: uuidSchema.nullable().optional(),
}).strict();

const cancelBodySchema = z.object({
  reason: z.string().trim().min(1).max(300).optional(),
}).strict();

const exceptionBodySchema = z.object({
  branchId: uuidSchema,
  startsAt: z.string().datetime({ offset: true }),
  endsAt: z.string().datetime({ offset: true }),
  reason: z.string().trim().min(1).max(300),
}).strict().refine((exception) => new Date(exception.startsAt) < new Date(exception.endsAt));

const bookingFiltersSchema = z.object({
  status: z.enum(statuses).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  salonId: uuidSchema.optional(),
  branchId: uuidSchema.optional(),
  page: pageSchema,
  pageSize: pageSizeSchema,
}).strict().refine((filters) => !filters.from || !filters.to || new Date(filters.from) < new Date(filters.to));

function parse<T>(schema: z.ZodType<T>, value: unknown, code = "VALIDATION_FAILED") {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new HttpError(400, code, result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
  }
  return result.data;
}

function parseAvailabilityQuery(value: unknown) {
  return parse(availabilityQuerySchema, value, "INVALID_AVAILABILITY_QUERY");
}

function normalizeBookingFilters(filters: z.infer<typeof bookingFiltersSchema>) {
  return {
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.from ? { from: new Date(filters.from) } : {}),
    ...(filters.to ? { to: new Date(filters.to) } : {}),
    ...(filters.salonId ? { salonId: filters.salonId } : {}),
    ...(filters.branchId ? { branchId: filters.branchId } : {}),
    page: filters.page,
    pageSize: filters.pageSize,
  };
}

function mapSlots(result: Awaited<ReturnType<typeof findAvailableSlots>>, date: string) {
  return {
    date,
    timezone: result.branch.timezone,
    currency: result.selection.currency,
    totalPrice: Number(result.selection.totalPrice),
    totalDurationMinutes: result.selection.totalDurationMinutes,
    reservedDurationMinutes: result.selection.reservedDurationMinutes,
    services: result.selection.services.map((service) => ({
      id: service.id,
      name: service.name,
      category: service.category,
      price: Number(service.price),
      currency: service.currency,
      durationMinutes: service.durationMinutes,
      bufferMinutes: service.bufferMinutes,
    })),
    slots: result.slots.map((slot) => ({
      barberId: slot.barberId,
      barberName: slot.barberName,
      startsAt: slot.startsAt.toISOString(),
      endsAt: slot.endsAt.toISOString(),
    })),
  };
}

export function createAvailabilityRouter(pool: Pool) {
  const router = Router();

  router.get("/salons/:salonId/availability", async (request, response) => {
    const salonId = parse(uuidSchema, request.params.salonId, "INVALID_SALON_ID");
    const query = parseAvailabilityQuery(request.query);
    const availability = await withSystemTransaction(pool, (client) => findAvailableSlots(client, {
      salonId,
      branchId: query.branchId,
      date: query.date,
      serviceIds: query.serviceIds,
      barberId: query.barberId ?? null,
      preferredStartTime: query.preferredStartTime,
      preferredEndTime: query.preferredEndTime,
    }));
    sendSuccess(response, 200, "Availability loaded", mapSlots(availability, query.date));
  });

  return router;
}

export function createBookingRouter(pool: Pool) {
  const router = Router();

  router.post("/bookings", requireRoles("customer"), async (request, response) => {
    const input = parse(bookingBodySchema, request.body);
    const idempotencyKey = request.header("idempotency-key")?.trim();
    if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
      throw new HttpError(400, "IDEMPOTENCY_KEY_REQUIRED", "Provide a valid Idempotency-Key header");
    }
    if (!request.auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");

    const booking = await createCustomerBooking(pool, request.auth, {
      salonId: input.salonId,
      branchId: input.branchId,
      serviceIds: input.serviceIds,
      barberId: input.barberId ?? null,
      startsAt: new Date(input.startsAt),
    }, idempotencyKey);
    sendSuccess(response, 201, "Booking created", booking);
  });

  const listCustomerBookings = async (request: Request, response: Response) => {
    if (!request.auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const filters = parse(bookingFiltersSchema, request.query, "INVALID_BOOKING_FILTERS");
    const result = await listBookings(pool, request.auth, normalizeBookingFilters(filters));
    sendSuccess(response, 200, "Bookings loaded", result);
  };
  router.get("/bookings", requireRoles("customer"), listCustomerBookings);
  router.get("/customers/me/bookings", requireRoles("customer"), listCustomerBookings);

  router.get("/bookings/:bookingId", requireRoles("customer"), async (request, response) => {
    if (!request.auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const bookingId = parse(uuidSchema, request.params.bookingId, "INVALID_BOOKING_ID");
    const booking = await getCustomerBooking(pool, request.auth, bookingId);
    sendSuccess(response, 200, "Booking loaded", booking);
  });

  router.post("/bookings/:bookingId/cancel", requireRoles("customer"), async (request, response) => {
    if (!request.auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const bookingId = parse(uuidSchema, request.params.bookingId, "INVALID_BOOKING_ID");
    const { reason } = parse(cancelBodySchema, request.body ?? {});
    const booking = await cancelCustomerBooking(pool, request.auth, bookingId, reason ?? "Cancelled by customer");
    sendSuccess(response, 200, "Booking cancelled", booking);
  });

  router.post("/bookings/:bookingId/reschedule", requireRoles("customer"), async (request, response) => {
    if (!request.auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const bookingId = parse(uuidSchema, request.params.bookingId, "INVALID_BOOKING_ID");
    const input = parse(rescheduleBodySchema, request.body);
    const booking = await rescheduleCustomerBooking(
      pool,
      request.auth,
      bookingId,
      new Date(input.startsAt),
      input.barberId,
    );
    sendSuccess(response, 200, "Booking rescheduled", booking);
  });

  router.get("/owner/bookings", requireRoles("owner"), async (request, response) => {
    if (!request.auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const filters = parse(bookingFiltersSchema, request.query, "INVALID_BOOKING_FILTERS");
    const result = await listBookings(pool, request.auth, normalizeBookingFilters(filters), true);
    sendSuccess(response, 200, "Salon bookings loaded", result);
  });

  router.get("/owner/bookings/:bookingId", requireRoles("owner"), async (request, response) => {
    if (!request.auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const bookingId = parse(uuidSchema, request.params.bookingId, "INVALID_BOOKING_ID");
    const booking = await getOwnerBookingDetail(pool, request.auth, bookingId);
    sendSuccess(response, 200, "Salon booking loaded", booking);
  });

  for (const action of ["confirm", "cancel", "complete", "no-show"] as const) {
    router.post(`/owner/bookings/:bookingId/${action}`, requireRoles("owner"), async (request, response) => {
      if (!request.auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
      const bookingId = parse(uuidSchema, request.params.bookingId, "INVALID_BOOKING_ID");
      const reason = action === "cancel" ? parse(cancelBodySchema, request.body ?? {}).reason : undefined;
      const transition = action === "no-show" ? "no_show" : action;
      const booking = await transitionOwnerBooking(pool, request.auth, bookingId, transition, reason);
      const message = {
        confirm: "Booking confirmed",
        cancel: "Booking cancelled",
        complete: "Booking completed",
        "no-show": "Booking marked no-show",
      }[action];
      sendSuccess(response, 200, message, booking);
    });
  }

  router.get("/owner/availability", requireRoles("owner"), async (request, response) => {
    if (!request.auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const query = parse(ownerAvailabilityQuerySchema, request.query, "INVALID_AVAILABILITY_QUERY");
    const availability = await withUserSystemTransaction(pool, request.auth, async (client) => {
      await assertOwnerOwnsSalon(client, request.auth!.id, query.salonId, query.branchId);
      return findAvailableSlots(client, {
        salonId: query.salonId,
        branchId: query.branchId,
        date: query.date,
        serviceIds: query.serviceIds,
        barberId: query.barberId ?? null,
        preferredStartTime: query.preferredStartTime,
        preferredEndTime: query.preferredEndTime,
      });
    });
    sendSuccess(response, 200, "Salon availability loaded", mapSlots(availability, query.date));
  });

  router.post("/owner/availability/exceptions", requireRoles("owner"), async (request, response) => {
    if (!request.auth) throw new HttpError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue");
    const input = parse(exceptionBodySchema, request.body, "INVALID_AVAILABILITY_EXCEPTION");
    const exception = await createOwnerAvailabilityException(pool, request.auth, {
      branchId: input.branchId,
      startsAt: new Date(input.startsAt),
      endsAt: new Date(input.endsAt),
      reason: input.reason,
    });
    sendSuccess(response, 201, "Availability exception created", exception);
  });

  return router;
}
