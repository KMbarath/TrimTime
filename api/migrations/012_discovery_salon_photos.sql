ALTER TABLE salons
  ADD COLUMN IF NOT EXISTS image_url text;

ALTER TABLE salon_branches
  ADD COLUMN IF NOT EXISTS image_url text;
