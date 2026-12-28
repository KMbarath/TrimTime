ALTER TABLE services ADD COLUMN description text;
ALTER TABLE appointments ADD COLUMN service_snapshot jsonb;
ALTER TABLE visit_services ADD COLUMN booked_service jsonb;

-- Legacy rows have no itemized price history. Capture the last known catalog values.
CREATE FUNCTION service_terms_snapshot(tenant uuid, ids uuid[], prior jsonb)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(jsonb_agg(coalesce(
    (SELECT entry FROM jsonb_array_elements(prior) entry WHERE entry->>'id'=s.id::text LIMIT 1),
    jsonb_build_object('id',s.id,'name',s.name,'priceInr',s.price_inr,'durationMinutes',s.duration_minutes)
  ) ORDER BY wanted.pos),'[]'::jsonb)
  FROM unnest(ids) WITH ORDINALITY wanted(id,pos)
  JOIN services s ON s.id=wanted.id AND s.salon_id=tenant
$$;
UPDATE appointments SET service_snapshot=service_terms_snapshot(salon_id,service_ids,NULL);
CREATE FUNCTION capture_appointment_terms() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.service_snapshot:=service_terms_snapshot(NEW.salon_id,NEW.service_ids,
    CASE WHEN TG_OP='UPDATE' THEN OLD.service_snapshot END);
  RETURN NEW;
END $$;
CREATE TRIGGER capture_appointment_terms BEFORE INSERT OR UPDATE OF service_ids ON appointments
FOR EACH ROW EXECUTE FUNCTION capture_appointment_terms();

UPDATE visit_services vs SET booked_service=service_terms_snapshot(v.salon_id,ARRAY[vs.service_id],a.service_snapshot)->0
FROM visits v LEFT JOIN appointments a ON a.id=v.appointment_id AND a.salon_id=v.salon_id
WHERE v.id=vs.visit_id;
CREATE FUNCTION capture_visit_terms() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT service_terms_snapshot(v.salon_id,ARRAY[NEW.service_id],a.service_snapshot)->0 INTO NEW.booked_service
  FROM visits v LEFT JOIN appointments a ON a.id=v.appointment_id AND a.salon_id=v.salon_id
  WHERE v.id=NEW.visit_id;
  RETURN NEW;
END $$;
CREATE TRIGGER capture_visit_terms BEFORE INSERT ON visit_services
FOR EACH ROW EXECUTE FUNCTION capture_visit_terms();
