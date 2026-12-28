ALTER TABLE visits ADD COLUMN token_day date, ADD COLUMN token_number integer, ADD COLUMN called_at timestamptz;
CREATE TABLE queue_token_counters(scope_id uuid NOT NULL,business_day date NOT NULL,last_number integer NOT NULL,PRIMARY KEY(scope_id,business_day));
WITH numbered AS (
 SELECT id,(created_at AT TIME ZONE 'Asia/Kolkata')::date d,
 row_number() OVER(PARTITION BY coalesce(branch_id,salon_id),(created_at AT TIME ZONE 'Asia/Kolkata')::date ORDER BY created_at,id) n FROM visits
)
UPDATE visits v SET token_day=d, token_number=n FROM numbered WHERE v.id=numbered.id;
INSERT INTO queue_token_counters SELECT coalesce(branch_id,salon_id),token_day,max(token_number) FROM visits GROUP BY 1,2;
CREATE UNIQUE INDEX visit_daily_token ON visits(coalesce(branch_id,salon_id),token_day,token_number);
CREATE FUNCTION allocate_visit_token() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.token_day:=(now() AT TIME ZONE 'Asia/Kolkata')::date;
 INSERT INTO queue_token_counters VALUES(coalesce(NEW.branch_id,NEW.salon_id),NEW.token_day,1)
 ON CONFLICT(scope_id,business_day) DO UPDATE SET last_number=queue_token_counters.last_number+1 RETURNING last_number INTO NEW.token_number;
 RETURN NEW;
END $$;
CREATE TRIGGER allocate_visit_token BEFORE INSERT ON visits FOR EACH ROW EXECUTE FUNCTION allocate_visit_token();
ALTER TABLE visits ALTER COLUMN token_day SET NOT NULL, ALTER COLUMN token_number SET NOT NULL;
