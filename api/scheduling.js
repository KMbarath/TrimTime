export const APPOINTMENT_SLOT_INTERVAL_MINUTES = 30;
export const ACTIVE_VISIT_STATUSES = ["requested", "on_the_way", "checked_in", "waiting", "assigned", "serving", "paused"];
export const TERMINAL_VISIT_STATUSES = ["completed", "cancelled", "no_show"];

export function assert(condition, message, status = 409) {
  if (!condition) {
    const error = new Error(message);
    error.status = status;
    throw error;
  }
}

export function normalizePolicy(policy = {}) {
  return {
    type: ["fair", "appointment_priority", "hybrid"].includes(policy.type) ? policy.type : "hybrid",
    appointmentProtectedMinutes: Number(policy.appointmentProtectedMinutes ?? 15),
    graceMinutes: Number(policy.graceMinutes ?? 10),
    lateMinutes: Number(policy.lateMinutes ?? 15),
    appointmentPriorityMinutes: Number(policy.appointmentPriorityMinutes ?? 30),
  };
}

export function hasSkill(barber, serviceId) {
  const skills = barber.serviceIds || barber.skills || [];
  return !skills.length || skills.includes(serviceId);
}

export function activeVisitFor(data, salonId, customer) {
  return (data.visits || []).find((visit) =>
    visit.salonId === salonId && visit.customer === customer &&
    ACTIVE_VISIT_STATUSES.includes(visit.status));
}

export function barberIsUnavailable(barber, at) {
  const instant = new Date(at).getTime();
  for (const leave of barber.leaves || []) {
    if (instant >= new Date(leave.start).getTime() && instant <= new Date(leave.end).getTime()) return true;
  }
  for (const unavailability of barber.unavailability || []) {
    if (instant >= new Date(unavailability.start).getTime() && instant <= new Date(unavailability.end).getTime()) return unavailability.reason || "unavailable";
  }
  for (const breakPeriod of barber.breaks || []) {
    if (instant >= new Date(breakPeriod.start).getTime() && instant <= new Date(breakPeriod.end).getTime()) return "break";
  }
  return false;
}

export function barberHasConflict(data, barberId, start, end) {
  const startMs = new Date(start).getTime();
  const endMs = new Date(end).getTime();
  return (data.visits || []).some((visit) =>
    visit.assignedBarberId === barberId &&
    ["assigned", "serving", "paused"].includes(visit.status) &&
    visit.startedAt && startMs < new Date(visit.startedAt).getTime() + (visit.estimatedDurationMinutes || 30) * 60000 &&
    endMs > new Date(visit.startedAt).getTime());
}

export function visitDuration(data, visit) {
  const serviceIds = visit.serviceIds?.length ? visit.serviceIds : (visit.serviceId ? [visit.serviceId] : []);
  const services = (visit.serviceSnapshot?.length?visit.serviceSnapshot:data.services||[]).filter((service) => serviceIds.includes(service.id));
  const base = services.reduce((total, service) => total + Number(service.durationMinutes ?? service.duration ?? 30), 0);
  return Number(visit.durationExtensionMinutes || 0) + (base || Number(visit.durationMinutes || 30));
}

export function waitingEstimate(data, visit, at = Date.now()) {
  const queue = sortedQueue(data, visit.salonId);
  const position = queue.findIndex((item) => item.id === visit.id);
  if (position < 0) return 0;
  const now = at instanceof Date ? at.getTime() : at;
  const branchId = visit.branchId || null;
  const barbers = (data.barbers || []).filter((barber) =>
    barber.salonId === visit.salonId && barber.active !== false &&
    (!barber.branchId || barber.branchId === branchId));
  const lanes = (barbers.length ? barbers : [{ id: null }]).map((barber) => ({
    barber,
    freeAt: now,
    reservations: [],
  }));
  const timeAway = barbers.flatMap((barber) => [
    ...(barber.breaks || []),
    ...(barber.leaves || []),
    ...(barber.unavailability || []),
    ...(data.barberBreaks || []).filter((period) => (period.barberId || period.barber_id) === barber.id),
    ...(data.barberLeaves || []).filter((period) => (period.barberId || period.barber_id) === barber.id),
  ].map((period) => ({
    barberId: barber.id,
    start: Date.parse(period.start || period.startsAt || period.starts_at || ""),
    end: Date.parse(period.end || period.endsAt || period.ends_at || ""),
  })).filter((period) => Number.isFinite(period.start) && Number.isFinite(period.end) && period.end > period.start));
  const activeStatuses = ["assigned", "serving", "paused"];
  const isActive = (item) => activeStatuses.includes(item.status);
  if (isActive(visit)) return 0;

  const activeAppointments = (data.appointments || []).filter((appointment) =>
    appointment.salonId === visit.salonId &&
    (!appointment.branchId || appointment.branchId === branchId) &&
    !(data.visits || []).some((appointmentVisit) =>
      appointmentVisit.appointmentId === appointment.id &&
      (appointmentVisit.physicalCheckedIn || isActive(appointmentVisit))) &&
    !TERMINAL_VISIT_STATUSES.includes(appointment.status));
  const appointmentIds = new Set(activeAppointments.map((appointment) => appointment.id));
  const reservations = activeAppointments.map((appointment) => {
    const start = Date.parse(appointment.startAt || appointment.startsAt || "");
    const end = Date.parse(appointment.endsAt || appointment.endAt || "");
    return {
      id: appointment.id,
      barberId: appointment.barberId || null,
      start: Number.isFinite(start) ? start : now,
      end: Number.isFinite(end) && end > start
        ? end
        : (Number.isFinite(start) ? start : now) + visitDuration(data, appointment) * 60000,
    };
  });
  for (const appointmentVisit of data.visits || []) {
    if (appointmentVisit.salonId === visit.salonId &&
      (!appointmentVisit.branchId || appointmentVisit.branchId === branchId) &&
      appointmentVisit.channel === "appointment" &&
      appointmentVisit.appointmentAt &&
      !appointmentVisit.physicalCheckedIn &&
      !isActive(appointmentVisit) &&
      !TERMINAL_VISIT_STATUSES.includes(appointmentVisit.status) &&
      !appointmentIds.has(appointmentVisit.appointmentId)) {
      const start = Date.parse(appointmentVisit.appointmentAt || "");
      if (Number.isFinite(start)) {
        reservations.push({
          id: appointmentVisit.appointmentId || appointmentVisit.id,
          barberId: appointmentVisit.assignedBarberId || null,
          start,
          end: start + visitDuration(data, appointmentVisit) * 60000,
        });
      }
    }
  }
  for (const lane of lanes) {
    lane.reservations = [
      ...reservations.filter((reservation) =>
        !reservation.barberId || !lane.barber.id || reservation.barberId === lane.barber.id),
      ...timeAway.filter((period) => period.barberId === lane.barber.id),
    ]
      .sort((a, b) => a.start - b.start);
  }

  const eligibleLanes = (item) => {
    const serviceIds = item.serviceIds?.length
      ? item.serviceIds
      : item.serviceId ? [item.serviceId] : [];
    const preferredId = item.assignedBarberId || item.preferredBarberId;
    return lanes.filter(({ barber }) =>
      (!preferredId || barber.id === preferredId) &&
      (!barber.id || !serviceIds.length || serviceIds.every((id) => hasSkill(barber, id))));
  };
  const startOnLane = (item, lane, startAt) => {
    const duration = visitDuration(data, item) * 60000;
    let start = Math.max(lane.freeAt, startAt);
    for (const reservation of lane.reservations) {
      if (reservation.end <= start) continue;
      if (reservation.start >= start + duration) break;
      start = reservation.end;
    }
    return start;
  };
  const place = (item, startAt) => {
    const eligible = eligibleLanes(item);
    const candidates = eligible.length ? eligible : lanes;
    const starts = candidates.map((lane) => ({ lane, start: startOnLane(item, lane, startAt) }));
    const { lane, start } = starts.reduce((best, current) =>
      current.start < best.start ? current : best);
    lane.freeAt = start + visitDuration(data, item) * 60000;
    return start;
  };

  for (const item of queue) {
    if (!isActive(item)) continue;
    const eligible = eligibleLanes(item);
    const candidates = eligible.length ? eligible : lanes;
    const lane = item.assignedBarberId
      ? candidates.find(({ barber }) => barber.id === item.assignedBarberId) || candidates[0]
      : candidates.reduce((best, current) =>
        current.freeAt < best.freeAt ? current : best);
    const duration = visitDuration(data, item);
    const startedAt = Date.parse(item.startedAt || item.started_at || "");
    const elapsed = item.status === "serving" && Number.isFinite(startedAt)
      ? Math.max(0, now - startedAt)
      : 0;
    lane.freeAt = Math.max(lane.freeAt, now + Math.max(0, duration * 60000 - elapsed));
  }

  for (const item of queue.slice(0, position)) {
    if (isActive(item)) continue;
    const appointmentAt = item.appointmentAt && !item.physicalCheckedIn
      ? Date.parse(item.appointmentAt)
      : now;
    place(item, Number.isFinite(appointmentAt) ? Math.max(now, appointmentAt) : now);
  }

  const appointmentAt = visit.appointmentAt && !visit.physicalCheckedIn
    ? Date.parse(visit.appointmentAt)
    : now;
  const eligible = eligibleLanes(visit);
  if (!eligible.length) return null;
  const start = Math.min(...eligible.map((lane) =>
    startOnLane(visit, lane, Number.isFinite(appointmentAt) ? appointmentAt : now)));
  return Math.max(0, Math.ceil((start - now) / 60000));
}

export function sortedQueue(data, salonId) {
  const salonPolicy = normalizePolicy((data.salonPolicies || []).find((policy) => policy.salonId === salonId)?.policy);
  const entries = (data.visits || []).filter((visit) =>
    visit.salonId === salonId && (!visit.metadata?.lifecycle?.deferredAt || visit.physicalCheckedIn) && ["waiting", "checked_in", "assigned", "on_the_way", "serving", "paused"].includes(visit.status));
  return entries.sort((a, b) => {
    const aAppointment = !a.metadata?.lifecycle?.deferredAt && Boolean(a.channel === "appointment" || a.appointmentId);
    const bAppointment = !b.metadata?.lifecycle?.deferredAt && Boolean(b.channel === "appointment" || b.appointmentId);
    if (salonPolicy.type === "appointment_priority" && aAppointment !== bAppointment) return aAppointment ? -1 : 1;
    if (salonPolicy.type === "hybrid" && aAppointment !== bAppointment) {
      const minutesUntilA = aAppointment ? (new Date(a.appointmentAt).getTime() - Date.now()) / 60000 : Infinity;
      const minutesUntilB = bAppointment ? (new Date(b.appointmentAt).getTime() - Date.now()) / 60000 : Infinity;
      if (minutesUntilA <= salonPolicy.appointmentPriorityMinutes || minutesUntilB <= salonPolicy.appointmentPriorityMinutes)
        return minutesUntilA - minutesUntilB;
    }
    const joined = v => new Date(v.metadata?.lifecycle?.deferredAt ? v.checkedInAt : v.createdAt);
    return joined(a) - joined(b);
  });
}

export function audit(data, actor, action, resourceType, resourceId, details = {}) {
  data.auditLogs ||= [];
  data.auditLogs.push({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    actor: actor || "anonymous",
    action,
    resourceType,
    resourceId,
    details,
  });
}

const nextStates = {
  requested: ["on_the_way","checked_in","cancelled","no_show"],
  on_the_way: ["checked_in","cancelled","no_show"],
  checked_in: ["waiting","serving","completed","cancelled","no_show"],
  waiting: ["checked_in","serving","completed","cancelled","no_show"],
  assigned: ["serving","completed","cancelled","no_show"],
  serving: ["paused","completed","cancelled"],
  paused: ["serving","completed","cancelled"],
};

export function validateTransition(visit, next) {
  if (next === "on_the_way") {
    assert(["requested","on_the_way"].includes(visit.status) &&
      !(visit.physicalCheckedIn || visit.physical_checked_in || visit.checkedInAt || visit.checked_in_at ||
        visit.startedAt || visit.started_at), "Visit already arrived or closed");
    return;
  }
  assert(nextStates[visit.status]?.includes(next), "Invalid lifecycle transition");
}

export function validateAssignment(visit) {
  assert(["checked_in","waiting"].includes(visit.status), "Check in before assignment");
}
