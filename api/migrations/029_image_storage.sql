ALTER TABLE salon_photos ADD COLUMN storage_provider text NOT NULL DEFAULT 'legacy'
  CHECK(storage_provider IN ('legacy','postgres'));
ALTER TABLE salon_photos ADD CONSTRAINT photo_owner_key UNIQUE(id,salon_id);
CREATE INDEX salon_photo_collection ON salon_photos(salon_id,branch_id,position);
DROP TRIGGER remove_photo ON salon_photos;
CREATE TRIGGER remove_photo AFTER DELETE ON salon_photos FOR EACH ROW
  WHEN (OLD.storage_provider='legacy') EXECUTE FUNCTION queue_photo_cleanup();

CREATE TABLE image_assets (
  id uuid PRIMARY KEY,
  salon_id uuid,
  photo_id uuid UNIQUE,
  user_id uuid UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  barber_id uuid UNIQUE REFERENCES barbers(id) ON DELETE CASCADE,
  category text NOT NULL CHECK(category IN ('salon','customer','barber')),
  provider text NOT NULL DEFAULT 'postgres' CHECK(provider='postgres'),
  mime_type text NOT NULL DEFAULT 'image/webp' CHECK(mime_type='image/webp'),
  size_bytes integer NOT NULL,
  width integer NOT NULL,
  height integer NOT NULL,
  content_hash text NOT NULL CHECK(length(content_hash)=64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(photo_id,salon_id) REFERENCES salon_photos(id,salon_id) ON DELETE CASCADE,
  CHECK(num_nonnulls(photo_id,user_id,barber_id)=1 AND
    (category='customer')=(user_id IS NOT NULL) AND (category='barber')=(barber_id IS NOT NULL)
    AND (photo_id IS NULL)=(salon_id IS NULL) AND (photo_id IS NULL OR id=photo_id)),
  CHECK(size_bytes BETWEEN 1 AND CASE WHEN category='salon' THEN 150000 ELSE 60000 END
    AND least(width,height)>0 AND greatest(width,height)<=CASE WHEN category='salon' THEN 1024 ELSE 256 END)
);
CREATE INDEX image_salon_hash ON image_assets(salon_id,content_hash);
CREATE TABLE image_bytes (
  id uuid PRIMARY KEY REFERENCES image_assets(id) ON DELETE CASCADE,
  content bytea NOT NULL CHECK(octet_length(content) BETWEEN 1 AND 150000)
);
CREATE TABLE image_budget (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  sampled_at timestamptz, database_bytes bigint, added_bytes bigint NOT NULL DEFAULT 0,
  project_sample bigint, project_growth bigint NOT NULL DEFAULT 0
);
INSERT INTO image_budget DEFAULT VALUES;
