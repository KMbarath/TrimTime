CREATE EXTENSION IF NOT EXISTS postgis;

ALTER TABLE salons
  ADD COLUMN IF NOT EXISTS location_geography geography(Point,4326)
  GENERATED ALWAYS AS (
    CASE WHEN latitude IS NULL OR longitude IS NULL THEN NULL
      ELSE ST_SetSRID(ST_MakePoint(longitude::double precision,latitude::double precision),4326)::geography
    END
  ) STORED;

ALTER TABLE salon_branches
  ADD COLUMN IF NOT EXISTS location_geography geography(Point,4326)
  GENERATED ALWAYS AS (
    CASE WHEN latitude IS NULL OR longitude IS NULL THEN NULL
      ELSE ST_SetSRID(ST_MakePoint(longitude::double precision,latitude::double precision),4326)::geography
    END
  ) STORED;

CREATE INDEX IF NOT EXISTS idx_salons_location_geography
  ON salons USING GIST(location_geography) WHERE location_geography IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_salon_branches_location_geography
  ON salon_branches USING GIST(location_geography) WHERE location_geography IS NOT NULL;
