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
  const services = (data.services || []).filter((service) => serviceIds.includes(service.id));
  const base = services.reduce((total, service) => total + Number(service.duration || 30), 0);
  return Number(visit.durationExtensionMinutes || 0) + (base || Number(visit.durationMinutes || 30));
}

export function waitingEstimate(data, visit) {
  const salonVisits = (data.visits || []).filter((item) =>
    item.salonId === visit.salonId && ACTIVE_VISIT_STATUSES.includes(item.status));
  const ahead = salonVisits
    .filter((item) => item.id !== visit.id)
    .filter((item) => ["assigned", "serving", "paused", "waiting", "checked_in"].includes(item.status))
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const uniqueBarbers = new Set((data.barbers || []).filter((barber) => barber.salonId === visit.salonId).map((barber) => barber.id)).size || 1;
  const minutesAhead = ahead.reduce((total, item) => total + visitDuration(data, item), 0);
  return Math.max(0, Math.ceil(minutesAhead / uniqueBarbers));
}

export function sortedQueue(data, salonId) {
  const salonPolicy = normalizePolicy((data.salonPolicies || []).find((policy) => policy.salonId === salonId)?.policy);
  const entries = (data.visits || []).filter((visit) => visit.salonId === salonId && ["waiting", "checked_in", "assigned", "on_the_way"].includes(visit.status));
  return entries.sort((a, b) => {
    const aAppointment = a.channel === "appointment" || a.appointmentId;
    const bAppointment = b.channel === "appointment" || b.appointmentId;
    if (salonPolicy.type === "appointment_priority" && aAppointment !== bAppointment) return aAppointment ? -1 : 1;
    if (salonPolicy.type === "hybrid" && aAppointment !== bAppointment) {
      const minutesUntilA = aAppointment ? (new Date(a.appointmentAt).getTime() - Date.now()) / 60000 : Infinity;
      const minutesUntilB = bAppointment ? (new Date(b.appointmentAt).getTime() - Date.now()) / 60000 : Infinity;
      if (minutesUntilA <= salonPolicy.appointmentPriorityMinutes || minutesUntilB <= salonPolicy.appointmentPriorityMinutes)
        return minutesUntilA - minutesUntilB;
    }
    return new Date(a.createdAt) - new Date(b.createdAt);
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
