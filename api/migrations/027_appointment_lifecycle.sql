-- An end earlier than the start belongs to the following local date.
ALTER TABLE salon_working_hours DROP CONSTRAINT salon_working_hours_valid_interval,
  ADD CONSTRAINT salon_working_hours_valid_interval CHECK (opens_at <> closes_at) NOT VALID;
ALTER TABLE barber_schedules DROP CONSTRAINT barber_schedules_check,
  ADD CONSTRAINT barber_schedules_check CHECK (starts_at <> ends_at);

CREATE INDEX lifecycle_visits ON visits(appointment_id) WHERE appointment_id IS NOT NULL;
CREATE VIEW reserved_appointments AS
 SELECT a.* FROM appointments a WHERE NOT EXISTS (
   SELECT 1 FROM visits v WHERE v.appointment_id=a.id AND v.metadata->'lifecycle' ? 'deferredAt'
 );

-- Choose the previous business day for the after-midnight portion of a shift.
CREATE FUNCTION appointment_close(sid uuid, bid uuid, starts timestamptz, zone_name text)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
 WITH local_time AS (SELECT starts AT TIME ZONE zone_name AS t),
 hours AS (
   SELECT h.* FROM salon_working_hours h WHERE h.salon_id=sid AND
   (h.branch_id=bid OR (h.branch_id IS NULL AND NOT EXISTS
     (SELECT 1 FROM salon_working_hours b WHERE b.salon_id=sid AND b.branch_id=bid)))
 ), periods AS (
   SELECT d, d+opens_at AS opening, d+closes_at+(closes_at<opens_at)::int*interval '1 day' AS closing
   FROM local_time CROSS JOIN LATERAL (VALUES(t::date),(t::date-1)) dates(d)
   JOIN hours ON weekday=extract(dow FROM d)
 )
 SELECT coalesce((SELECT max(closing) FROM periods WHERE d=coalesce(
   (SELECT max(d) FROM periods WHERE opening<=t AND t<closing),t::date)),
   (t::date+1)::timestamp) AT TIME ZONE zone_name FROM local_time
$$;
