import {jsonCapacity} from "./capacity.js";
import {
  ACTIVE_VISIT_STATUSES,
  APPOINTMENT_SLOT_INTERVAL_MINUTES,
  hasSkill,
  visitDuration,
} from "./scheduling.js";

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function localDateTimeToInstant(date, minutes, timeZone) {
  const [year, month, day] = date.split("-").map(Number);
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  let instant = localAsUtc;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(instant))
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, Number(part.value)]));
    const representedAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    instant = localAsUtc - (representedAsUtc - instant);
  }
  return instant;
}

function timeInMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(value || ""));
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function validDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

export function localDateAt(instant, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(instant))
    .filter((part) => part.type !== "literal")
    .map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function intervalOverlaps(start, end, periodStart, periodEnd) {
  const from = new Date(periodStart).getTime();
  const to = new Date(periodEnd).getTime();
  return Number.isFinite(from) && Number.isFinite(to) && start < to && end > from;
}

export function buildJsonAppointmentAvailability(data, options) {
  const { salonId, branchId = null, serviceIds, barberId = null, date, excludeAppointmentId = null } = options;
  if (!salonId || !Array.isArray(serviceIds) || serviceIds.length === 0 || !validDate(date)) {
    fail("salonId, serviceIds and a valid date are required");
  }
  if (new Set(serviceIds).size !== serviceIds.length) fail("Duplicate services are not allowed");

  const salon = (data.salons || []).find((item) => item.id === salonId);
  if (!salon) fail("Salon not found", 404);
  const branch = branchId && (data.branches || data.salonBranches || []).find((item) =>
    item.id === branchId && item.salonId === salonId);
  if (branchId && !branch) fail("Branch not found in salon", 400);

  const services = (data.services || []).filter((item) =>
    serviceIds.includes(item.id) && item.salonId === salonId && item.active !== false);
  if (services.length !== serviceIds.length) fail("Service not found or inactive in salon");
  const serviceBranches = [...new Set(services.map((item) => item.branchId).filter(Boolean))];
  if (serviceBranches.length > 1 || (serviceBranches.length && services.some((item) => !item.branchId))) {
    fail("Services span multiple branches");
  }
  if (branchId && serviceBranches.length && serviceBranches[0] !== branchId) {
    fail("Service is not available at this branch");
  }
  const effectiveBranchId = branchId || serviceBranches[0] || null;
  const room=jsonCapacity(data,salonId,effectiveBranchId,excludeAppointmentId);
  const effectiveBranch = branch || (data.branches || data.salonBranches || []).find((item) =>
    item.id === effectiveBranchId && item.salonId === salonId);
  const timeZone = effectiveBranch?.timezone || salon.timezone || "Asia/Kolkata";
  const booked=excludeAppointmentId&&data.appointments?.find(a=>a.id===excludeAppointmentId&&a.salonId===salonId)?.serviceSnapshot;
  const durationMinutes = services.reduce((total, item) =>
    total + Number(booked?.find?.(s=>s.id===item.id)?.durationMinutes ?? item.durationMinutes ?? item.duration ?? 30), 0);
  const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  const allSalonHours = (data.salonWorkingHours || data.workingHours || []).filter((period) =>
    (period.salonId || period.salon_id) === salonId);
  const branchHours = allSalonHours.filter((period) =>
    (period.branchId || period.branch_id) === effectiveBranchId);
  const rootHours = allSalonHours.filter((period) => !(period.branchId || period.branch_id));
  const useBranchHours = Boolean(effectiveBranchId && branchHours.length);
  const operatingHoursConfigured = useBranchHours || rootHours.length > 0;
  const operatingHours = (useBranchHours ? branchHours : rootHours)
    .filter((period) => Number(period.weekday) === weekday)
    .map((period) => ({
      opensAt: timeInMinutes(period.opensAt || period.opens_at),
      closesAt: timeInMinutes(period.closesAt || period.closes_at),
    }))
    .filter((period) => period.opensAt !== null && period.closesAt !== null && period.opensAt < period.closesAt);
  const schedules = data.schedules || data.barberSchedules || [];
  const barbers = (data.barbers || []).filter((barber) =>
    barber.salonId === salonId && barber.active !== false
    && (!effectiveBranchId || !barber.branchId || barber.branchId === effectiveBranchId)
    && (!barberId || barber.id === barberId)
    && serviceIds.every((id) => hasSkill(barber, id)));
  const intervalMinutes = APPOINTMENT_SLOT_INTERVAL_MINUTES;
  const now = Date.now();
  const slots = [];

  for (const barber of barbers) {
    const barberSchedules = [
      ...(barber.schedules || []),
      ...schedules.filter((schedule) => schedule.barberId === barber.id),
    ].filter((schedule) => Number(schedule.weekday) === weekday);
    const periods = [
      ...(barber.breaks || []),
      ...(barber.leaves || []),
      ...(barber.unavailability || []),
      ...(data.barberBreaks || []).filter((period) => period.barberId === barber.id),
      ...(data.barberLeaves || []).filter((period) => period.barberId === barber.id),
    ];

    for (const schedule of barberSchedules) {
      const opensAt = timeInMinutes(schedule.startsAt || schedule.start);
      const closesAt = timeInMinutes(schedule.endsAt || schedule.end);
      if (opensAt === null || closesAt === null || closesAt <= opensAt) continue;

      for (let startMinute = opensAt; startMinute + durationMinutes <= closesAt; startMinute += intervalMinutes) {
        const endMinute = startMinute + durationMinutes;
        if (operatingHoursConfigured && !operatingHours.some((period) =>
          startMinute >= period.opensAt && endMinute <= period.closesAt)) continue;
        const start = localDateTimeToInstant(date, startMinute, timeZone);
        const end = start + durationMinutes * 60_000;
        if (start < now || !room(start,end)) continue;

        const appointmentConflict = (data.appointments || []).some((appointment) => {
          if (appointment.id === excludeAppointmentId || appointment.salonId !== salonId || appointment.barberId !== barber.id
            || ["cancelled", "no_show", "completed"].includes(appointment.status)) return false;
          const appointmentStart = appointment.startAt || appointment.startsAt;
          const appointmentServiceIds = appointment.serviceIds || (appointment.serviceId ? [appointment.serviceId] : []);
          const appointmentDuration = (data.services || [])
            .filter((item) => appointmentServiceIds.includes(item.id))
            .reduce((total, item) => total + Number(item.durationMinutes ?? item.duration ?? 30), 0) || 30;
          const appointmentEnd = appointment.endsAt
            || new Date(new Date(appointmentStart).getTime() + appointmentDuration * 60_000).toISOString();
          return intervalOverlaps(start, end, appointmentStart, appointmentEnd);
        });
        const visitConflict = (data.visits || []).some((visit) => {
          if (visit.appointmentId === excludeAppointmentId || visit.salonId !== salonId || visit.assignedBarberId !== barber.id
            || !ACTIVE_VISIT_STATUSES.includes(visit.status)) return false;
          const visitStart = visit.startedAt || visit.appointmentAt || visit.createdAt;
          const visitEnd = new Date(new Date(visitStart).getTime() + visitDuration(data, visit) * 60_000).toISOString();
          return intervalOverlaps(start, end, visitStart, visitEnd);
        });
        const unavailable = periods.some((period) => intervalOverlaps(
          start, end, period.startAt || period.startsAt || period.start, period.endsAt || period.end,
        ));
        if (appointmentConflict || visitConflict || unavailable) continue;

        slots.push({
          barberId: barber.id,
          barberName: barber.name,
          startAt: new Date(start).toISOString(),
          endAt: new Date(end).toISOString(),
          durationMinutes,
        });
      }
    }
  }

  const uniqueSlots = new Map();
  for (const slot of slots) uniqueSlots.set(`${slot.barberId}:${slot.startAt}`, slot);
  return {
    salonId,
    branchId: effectiveBranchId,
    date,
    durationMinutes,
    slots: [...uniqueSlots.values()].sort((a, b) =>
      a.startAt.localeCompare(b.startAt) || a.barberName.localeCompare(b.barberName)),
  };
}
