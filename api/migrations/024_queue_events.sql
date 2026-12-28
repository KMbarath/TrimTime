ALTER TABLE visits ADD COLUMN delayed_at timestamptz, ADD COLUMN turn_alert_at timestamptz, ADD COLUMN last_eta timestamptz;
CREATE FUNCTION queue_visit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.customer_id IS NOT NULL AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.delayed_at IS DISTINCT FROM OLD.delayed_at) THEN
   INSERT INTO notifications(id,user_id,salon_id,type,payload)
   VALUES(gen_random_uuid(),NEW.customer_id,NEW.salon_id,'queue_status',jsonb_build_object('visitId',NEW.id,'message',
    CASE WHEN NEW.delayed_at IS DISTINCT FROM OLD.delayed_at THEN 'Your service is delayed.' ELSE 'Visit status · '||replace(NEW.status,'_',' ') END));
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER queue_visit_change AFTER UPDATE OF status,delayed_at ON visits FOR EACH ROW EXECUTE FUNCTION queue_visit_change();
