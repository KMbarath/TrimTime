CREATE TABLE salon_photos (
  id uuid PRIMARY KEY,
  salon_id uuid NOT NULL REFERENCES salons(id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position >= 0),
  category text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX salon_photos_order ON salon_photos(salon_id, position);
-- Track unfinished uploads and deleted objects until private storage confirms removal.
CREATE TABLE photo_cleanup (id uuid PRIMARY KEY, due_at timestamptz NOT NULL DEFAULT now());
CREATE FUNCTION queue_photo_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO photo_cleanup(id) VALUES (OLD.id) ON CONFLICT DO NOTHING;
  RETURN OLD;
END $$;
CREATE TRIGGER remove_photo AFTER DELETE ON salon_photos FOR EACH ROW EXECUTE FUNCTION queue_photo_cleanup();
