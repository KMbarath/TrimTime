ALTER TABLE users
  ADD COLUMN IF NOT EXISTS demo_test_id text;

ALTER TABLE salons
  ADD COLUMN IF NOT EXISTS demo_test_id text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_demo_test_id
  ON users(demo_test_id)
  WHERE demo_test_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_salons_demo_test_id
  ON salons(demo_test_id)
  WHERE demo_test_id IS NOT NULL;
