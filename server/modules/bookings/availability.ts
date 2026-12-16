import type { PoolClient } from "pg";
import { HttpError } from "../../http/errors.js";

const MAX_RESERVED_MINUTES = 720;

export interface BookingServiceSnapshot {
  id: string;
  name: string;
  category: string;
  description: string;
  price: string;
  currency: string;
  durationMinutes: number;
  bufferMinutes: number;
}

export interface BookingSlot {
  barberId: string;
  barberName: string;
  startsAt: Date;
  endsAt: Date;
  resourceReservedUntil: Date;
}

export interface AvailabilityRequest {
  salonId: string;
  branchId: string;
  date: string;
  serviceIds: string[];
  barberId?: string | null;
  preferredStartTime?: string | undefined;
  preferredEndTime?: string | undefined;
  startsAt?: Date;
  excludeBookingId?: string;
  selectionOverride?: BookingServiceSelection;
}

export interface BookingServiceSelection {
  services: BookingServiceSnapshot[];
  currency: string;
  totalPrice: string;
  totalDurationMinutes: number;
  reservedDurationMinutes: number;
}

interface BranchRow {
  timezone: string;
  appointment_slot_interval_minutes: number;
}

interface ServiceRow {
  id: string;
  name: string;
  category: string;
  description: string;
  price: string;
  currency: string;
  duration_minutes: number;
  buffer_minutes: number;
}

interface SlotRow {
  barber_id: string;
  barber_name: string;
  starts_at: Date;
  ends_at: Date;
  resource_reserved_until: Date;
}

function priceInCents(price: string) {
  const [whole, fraction = ""] = price.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2));
}

function formatCents(cents: number) {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

export async function loadBookingServices(
  client: PoolClient,
  salonId: string,
  branchId: string,
  serviceIds: string[],
): Promise<BookingServiceSelection> {
  const branchResult = await client.query<BranchRow>(
    `SELECT b.timezone, b.appointment_slot_interval_minutes
     FROM salons s
     JOIN salon_branches b ON b.salon_id = s.id
     WHERE s.id = $1 AND b.id = $2
       AND s.verification_status = 'verified' AND s.is_active AND s.deleted_at IS NULL
       AND b.is_active AND b.deleted_at IS NULL`,
    [salonId, branchId],
  );
  const branch = branchResult.rows[0];
  if (!branch) throw new HttpError(404, "SALON_BRANCH_NOT_FOUND", "This salon branch is not available");

  const serviceResult = await client.query<ServiceRow>(
    `SELECT id, name, category, description, price, currency, duration_minutes, buffer_minutes
     FROM services
     WHERE salon_id = $1 AND branch_id = $2 AND id = ANY($3::uuid[])
       AND is_active AND deleted_at IS NULL
     ORDER BY id`,
    [salonId, branchId, serviceIds],
  );
  if (serviceResult.rows.length !== serviceIds.length) {
    throw new HttpError(400, "INVALID_SERVICE", "One or more selected services are unavailable at this branch");
  }

  const currencies = new Set(serviceResult.rows.map(({ currency }) => currency));
  if (currencies.size !== 1) {
    throw new HttpError(409, "SERVICE_CURRENCY_MISMATCH", "Selected services must use the same currency");
  }

  const services = serviceResult.rows.map((service) => ({
    id: service.id,
    name: service.name,
    category: service.category,
    description: service.description,
    price: service.price,
    currency: service.currency,
    durationMinutes: service.duration_minutes,
    bufferMinutes: service.buffer_minutes,
  }));
  const totalPriceCents = services.reduce((total, service) => total + priceInCents(service.price), 0);
  const totalDurationMinutes = services.reduce((total, service) => total + service.durationMinutes, 0);
  const reservedDurationMinutes = services.reduce(
    (total, service) => total + service.durationMinutes + service.bufferMinutes,
    0,
  );
  if (reservedDurationMinutes > MAX_RESERVED_MINUTES) {
    throw new HttpError(400, "SERVICE_DURATION_TOO_LONG", "The selected services exceed the maximum appointment duration");
  }

  return {
    services,
    currency: services[0]!.currency,
    totalPrice: formatCents(totalPriceCents),
    totalDurationMinutes,
    reservedDurationMinutes,
  };
}

export async function assertBarberQualified(
  client: PoolClient,
  salonId: string,
  branchId: string,
  barberId: string,
  serviceIds: string[],
) {
  const barberResult = await client.query<{ id: string }>(
    `SELECT ep.id
     FROM employee_profiles ep
     JOIN users u ON u.id = ep.user_id
     WHERE ep.id = $1 AND ep.salon_id = $2
       AND (ep.branch_id IS NULL OR ep.branch_id = $3)
       AND ep.is_active AND u.primary_role = 'barber' AND u.status = 'active' AND u.deleted_at IS NULL`,
    [barberId, salonId, branchId],
  );
  if (!barberResult.rows[0]) {
    throw new HttpError(404, "BARBER_NOT_AVAILABLE", "This barber is not available at the selected branch");
  }

  const skillsResult = await client.query<{ skill_count: number }>(
    `SELECT count(DISTINCT bs.service_id)::int AS skill_count
     FROM barber_services bs
     JOIN services sv ON sv.id = bs.service_id AND sv.salon_id = $2 AND sv.branch_id = $3
     WHERE bs.employee_id = $1 AND bs.service_id = ANY($4::uuid[])`,
    [barberId, salonId, branchId, serviceIds],
  );
  if (skillsResult.rows[0]?.skill_count !== serviceIds.length) {
    throw new HttpError(422, "BARBER_NOT_QUALIFIED", "The selected barber does not provide every selected service");
  }
}

export async function findAvailableSlots(client: PoolClient, request: AvailabilityRequest) {
  const liveSelection = await loadBookingServices(client, request.salonId, request.branchId, request.serviceIds);
  const selection = request.selectionOverride ?? liveSelection;
  if (request.barberId) {
    await assertBarberQualified(client, request.salonId, request.branchId, request.barberId, request.serviceIds);
  }

  const branchResult = await client.query<BranchRow>(
    `SELECT timezone, appointment_slot_interval_minutes
     FROM salon_branches
     WHERE id = $1 AND salon_id = $2`,
    [request.branchId, request.salonId],
  );
  const branch = branchResult.rows[0];
  if (!branch) throw new HttpError(404, "SALON_BRANCH_NOT_FOUND", "This salon branch is not available");

  const slotsResult = await client.query<SlotRow>(
    `WITH branch_hours AS (
       SELECT b.id AS branch_id, b.salon_id, b.timezone, b.appointment_slot_interval_minutes,
              h.opens_at, h.closes_at
       FROM salons s
       JOIN salon_branches b ON b.salon_id = s.id
       JOIN salon_business_hours h ON h.branch_id = b.id
       WHERE s.id = $1 AND b.id = $2
         AND s.verification_status = 'verified' AND s.is_active AND s.deleted_at IS NULL
         AND b.is_active AND b.deleted_at IS NULL
         AND h.day_of_week = EXTRACT(DOW FROM $3::date)::smallint
         AND NOT h.is_closed
         AND NOT EXISTS (
           SELECT 1 FROM salon_holidays holiday
           WHERE holiday.branch_id = b.id AND holiday.holiday_date = $3::date
         )
     ),
     eligible_barbers AS (
       SELECT ep.id, u.display_name
       FROM employee_profiles ep
       JOIN users u ON u.id = ep.user_id
       WHERE ep.salon_id = $1 AND (ep.branch_id IS NULL OR ep.branch_id = $2)
         AND ep.is_active AND u.primary_role = 'barber' AND u.status = 'active' AND u.deleted_at IS NULL
         AND ($5::uuid IS NULL OR ep.id = $5)
         AND NOT EXISTS (
           SELECT 1
           FROM unnest($4::uuid[]) AS selected(service_id)
           WHERE NOT EXISTS (
             SELECT 1 FROM barber_services bs
             WHERE bs.employee_id = ep.id AND bs.service_id = selected.service_id
           )
         )
     ),
     candidate_slots AS (
       SELECT eb.id AS barber_id, eb.display_name AS barber_name,
              generated.local_start,
              generated.local_start AT TIME ZONE bh.timezone AS starts_at,
              (generated.local_start AT TIME ZONE bh.timezone)
                + make_interval(mins => $6::integer) AS ends_at,
              (generated.local_start AT TIME ZONE bh.timezone)
                + make_interval(mins => $7::integer) AS resource_reserved_until,
              bh.branch_id, bh.timezone
       FROM branch_hours bh
       CROSS JOIN eligible_barbers eb
       CROSS JOIN LATERAL generate_series(
         ($3::date + bh.opens_at)::timestamp,
         ($3::date + bh.closes_at - make_interval(mins => $7::integer))::timestamp,
         make_interval(mins => bh.appointment_slot_interval_minutes::integer)
       ) AS generated(local_start)
     )
     SELECT slot.barber_id, slot.barber_name, slot.starts_at, slot.ends_at, slot.resource_reserved_until
     FROM candidate_slots slot
     WHERE slot.starts_at > now()
       AND slot.starts_at AT TIME ZONE slot.timezone = slot.local_start
       AND (slot.resource_reserved_until AT TIME ZONE slot.timezone)::date = $3::date
       AND ($8::timestamptz IS NULL OR slot.starts_at = $8::timestamptz)
       AND EXISTS (
         SELECT 1 FROM barber_schedules schedule
         WHERE schedule.employee_id = slot.barber_id
           AND schedule.day_of_week = EXTRACT(DOW FROM $3::date)::smallint
           AND schedule.is_available
           AND schedule.starts_at <= slot.local_start::time
           AND schedule.ends_at >= (slot.resource_reserved_until AT TIME ZONE slot.timezone)::time
       )
       AND NOT EXISTS (
         SELECT 1 FROM barber_breaks pause
         WHERE pause.employee_id = slot.barber_id
           AND pause.starts_at < slot.resource_reserved_until AND pause.ends_at > slot.starts_at
       )
       AND NOT EXISTS (
         SELECT 1 FROM bookings busy
         WHERE busy.assigned_employee_id = slot.barber_id
           AND busy.id IS DISTINCT FROM $9::uuid
           AND busy.status IN ('pending', 'confirmed', 'rescheduled', 'queued', 'called', 'checked_in', 'in_service')
           AND busy.scheduled_start_at < slot.resource_reserved_until
           AND COALESCE(busy.resource_reserved_until, busy.scheduled_end_at) > slot.starts_at
       )
       AND NOT EXISTS (
         SELECT 1 FROM salon_availability_exceptions closure
         WHERE closure.branch_id = slot.branch_id
           AND closure.starts_at < slot.resource_reserved_until AND closure.ends_at > slot.starts_at
       )
       AND EXISTS (
         SELECT 1
         FROM chairs chair
         WHERE chair.branch_id = slot.branch_id AND chair.is_active AND chair.maintenance_note IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM bookings chair_booking
             WHERE chair_booking.chair_id = chair.id
               AND chair_booking.id IS DISTINCT FROM $9::uuid
               AND chair_booking.status IN ('pending', 'confirmed', 'rescheduled', 'queued', 'called', 'checked_in', 'in_service')
               AND chair_booking.scheduled_start_at < slot.resource_reserved_until
               AND COALESCE(chair_booking.resource_reserved_until, chair_booking.scheduled_end_at) > slot.starts_at
           )
           AND NOT EXISTS (
             SELECT 1 FROM chair_assignments assignment
             WHERE assignment.chair_id = chair.id
               AND assignment.employee_id <> slot.barber_id
               AND assignment.starts_at < slot.resource_reserved_until
               AND COALESCE(assignment.ends_at, 'infinity'::timestamptz) > slot.starts_at
           )
       )
       AND ($10::time IS NULL OR slot.local_start::time >= $10::time)
       AND ($11::time IS NULL OR slot.local_start::time < $11::time)
     ORDER BY slot.starts_at, slot.barber_name, slot.barber_id`,
    [
      request.salonId,
      request.branchId,
      request.date,
      request.serviceIds,
      request.barberId ?? null,
      selection.totalDurationMinutes,
      selection.reservedDurationMinutes,
      request.startsAt ?? null,
      request.excludeBookingId ?? null,
      request.preferredStartTime ?? null,
      request.preferredEndTime ?? null,
    ],
  );

  return {
    branch,
    selection,
    slots: slotsResult.rows.map((slot) => ({
      barberId: slot.barber_id,
      barberName: slot.barber_name,
      startsAt: slot.starts_at,
      endsAt: slot.ends_at,
      resourceReservedUntil: slot.resource_reserved_until,
    })),
  };
}

export async function lockAvailableChair(
  client: PoolClient,
  branchId: string,
  barberId: string,
  startsAt: Date,
  resourceReservedUntil: Date,
) {
  const result = await client.query<{ id: string }>(
    `SELECT chair.id
     FROM chairs chair
     WHERE chair.branch_id = $1 AND chair.is_active AND chair.maintenance_note IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM bookings busy
         WHERE busy.chair_id = chair.id
           AND busy.status IN ('pending', 'confirmed', 'rescheduled', 'queued', 'called', 'checked_in', 'in_service')
           AND busy.scheduled_start_at < $3 AND COALESCE(busy.resource_reserved_until, busy.scheduled_end_at) > $2
       )
       AND NOT EXISTS (
         SELECT 1 FROM chair_assignments assignment
         WHERE assignment.chair_id = chair.id AND assignment.employee_id <> $4
           AND assignment.starts_at < $3
           AND COALESCE(assignment.ends_at, 'infinity'::timestamptz) > $2
       )
     ORDER BY chair.name, chair.id
     LIMIT 1
     FOR UPDATE OF chair SKIP LOCKED`,
    [branchId, startsAt, resourceReservedUntil, barberId],
  );
  return result.rows[0]?.id;
}
