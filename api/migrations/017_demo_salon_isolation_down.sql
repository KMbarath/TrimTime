DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM salons WHERE demo_test_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM users WHERE demo_test_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Remove explicitly identified demo records before rolling back migration 017';
  END IF;
END $$;

DROP INDEX IF EXISTS uq_users_demo_test_id;
DROP INDEX IF EXISTS uq_salons_demo_test_id;
ALTER TABLE salons DROP COLUMN IF EXISTS demo_test_id;
ALTER TABLE users DROP COLUMN IF EXISTS demo_test_id;
