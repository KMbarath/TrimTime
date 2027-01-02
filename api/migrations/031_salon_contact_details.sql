ALTER TABLE salons
  ADD COLUMN IF NOT EXISTS business_phone varchar(32),
  ADD COLUMN IF NOT EXISTS business_email text;

UPDATE salons salon
SET business_phone=application.business_phone,
    business_email=application.business_email
FROM owner_applications application
WHERE application.salon_id=salon.id
  AND application.status='approved'
  AND salon.business_phone IS NULL
  AND salon.business_email IS NULL;