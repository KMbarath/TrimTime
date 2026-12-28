ALTER TABLE salon_photos DROP COLUMN branch_id;
ALTER TABLE barbers DROP COLUMN avatar, DROP COLUMN contact_phone;
ALTER TABLE salon_branches DROP COLUMN chair_count, DROP COLUMN unavailable_chairs;
