ALTER TABLE salons
  ADD COLUMN image_url text,
  ADD CONSTRAINT salons_image_url_check
    CHECK (image_url IS NULL OR (image_url LIKE '/uploads/salons/%' AND length(image_url) <= 200));
