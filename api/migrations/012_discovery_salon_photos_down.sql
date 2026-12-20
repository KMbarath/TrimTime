ALTER TABLE salon_branches
  DROP COLUMN IF EXISTS image_url;

ALTER TABLE salons
  DROP COLUMN IF EXISTS image_url;
