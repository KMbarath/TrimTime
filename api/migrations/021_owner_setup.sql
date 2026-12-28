ALTER TABLE salon_branches ADD COLUMN chair_count integer CHECK(chair_count BETWEEN 1 AND 500),
 ADD COLUMN unavailable_chairs integer[] NOT NULL DEFAULT '{}';
ALTER TABLE barbers ADD COLUMN contact_phone text, ADD COLUMN avatar text;
ALTER TABLE salon_photos ADD COLUMN branch_id uuid REFERENCES salon_branches(id) ON DELETE CASCADE;
