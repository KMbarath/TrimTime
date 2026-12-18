# TrimTime Database Migration Plan

## Source

Current persistence: `api/data/trimtime.json`.
The JSON file must remain unchanged until import verification is complete. A pre-migration backup exists under `api/data/backups/`.

## Target

PostgreSQL relational schema with UUID keys, UTC timestamps, explicit salon timezone, INR currency fields, foreign keys, indexes, tenant scoping, and critical-operation transactions.

Minimum entities:

- users, user_profiles, customer_profiles, salon_members
- salons, salon_branches
- services, service_categories, barber_services
- barbers, barber_schedules, barber_breaks, barber_leaves
- salon_working_hours, salon_policies
- appointments, visits, visit_services
- queue_entries, queue_events
- notifications, notification_preferences, device_tokens
- payments, refunds
- subscription_plans, subscriptions, invoices
- reviews, complaints
- audit_logs, otp_verifications, idempotency_keys

## Migration procedure

1. Copy the JSON source to a dated backup and record `shasum -a 256`.
2. Provision an isolated PostgreSQL database; verify the database name before tests.
3. Run `NODE_ENV=development DATABASE_URL="$TEST_DATABASE_URL" npm run db:migrate -w api`.
4. Run `NODE_ENV=development TRIMTIME_ALLOW_DATA_IMPORT=true JSON_SOURCE="$JSON_BACKUP" DATABASE_URL="$TEST_DATABASE_URL" npm run db:import -w api`.
5. Review the report's per-collection source/import/duplicate/rejected counts, relationship errors, and `reconciliation.passed`.
6. Rerun the importer and verify unchanged target counts and duplicate-only disposition.
7. Run `TRIMTIME_PG_TEST_URL="$TEST_DATABASE_URL" npm test -w api`, plus `npm run build`.
8. Back up the PostgreSQL test DB with matching-major `pg_dump -Fc`.
9. Restore into a separate empty test database using matching-major `pg_restore`; compare the table counts and application queries.
10. Only after written sign-off set `TRIMTIME_STORAGE=postgres` in the deployment. Keep the JSON source read-only and available for rollback.

The API selects PostgreSQL only when `TRIMTIME_STORAGE=postgres`; default behavior remains JSON. No production switch was made during this work.

## Verified Phase 1 evidence

- Importer exercised against a fixture spanning 16 populated source collection families: 16 records imported, 0 rejected, 0 relationship errors; repeat import reported duplicates and left source-record table totals unchanged.
- A second non-empty fixture covered salon membership, schedules, breaks, leaves, queue entries, queue events, and linked appointments/visits: all relationships reconciled, rerun counts remained stable, and the owner-membership duplicate was correctly classified.
- Existing live JSON source remains unchanged. SHA-256 of source and pre-migration backup: `da2bb7930d5222a3fa1d0b8c51e42085417ff289bcb9427636ff0b918b432e56`.
- PostgreSQL backup/restore run against disposable DBs: restored salon/service/visit/appointment/audit counts matched `1:1:1:1:1`.
- All down migrations `006` through `001` ran successfully in the earlier rollback verification. During production-readiness finalization, all eight migrations `001` through `008` were applied and rolled back in reverse order on a newly created local disposable database; only `schema_migrations` remained, then that database was removed.
- PostgreSQL routes and transactional operations were integration-tested against a database named `trimtime_pg_test`.
- Existing JSON-backed scheduling tests remain intact and passing.
- Fresh local preproduction snapshot created at `api/data/backups/trimtime-preproduction-snapshot-20261218T091939Z.json`; source and snapshot SHA-256 both equal `da2bb7930d5222a3fa1d0b8c51e42085417ff289bcb9427636ff0b918b432e56`. The source has zero records in its supported collections and is not verified as production data.

These are local/test-fixture results, not a production-data migration sign-off.

## Production safeguards and current evidence

- API startup now requires explicit `NODE_ENV`, rejects JSON persistence outside development/tests, requires PostgreSQL and a verified `sslmode=verify-full` URL outside development/tests, and requires a high-entropy key, exact HTTPS CORS origins, and configured HTTPS OTP relay.
- Development mock authentication is rejected outside development/tests. Production migration requires `TRIMTIME_ALLOW_PRODUCTION_MIGRATIONS=true`; any JSON import requires `TRIMTIME_ALLOW_DATA_IMPORT=true`.
- The current production deployment checklist is in `PRODUCTION_DEPLOYMENT.md`.
- No production database was contacted. No production JSON snapshot was supplied; the new local snapshot is empty. Production import, full entity/relationship reconciliation, provider backups, and isolated production restore remain unverified and unsigned.

## Rollback

Before cutover, rollback is to keep/revert `TRIMTIME_STORAGE=json`; no JSON records were modified. For a failed pre-production import, discard only the explicitly disposable target database after preserving its report. After PostgreSQL has accepted live writes, do not switch back to JSON without reconciling those writes. Apply the numbered down migrations in reverse order only to an explicitly approved disposable database; production rollback should use a verified provider snapshot and a reviewed recovery procedure.

## Phase 1 completion and operational sign-off

Phase 1 implementation acceptance is complete for the local repository: PostgreSQL-mode Express routes use repositories, appointment/visit/queue/assignment operations are transactional, the importer is repeatable with reconciliation output, and test-database restore is verified.

Production cutover remains explicitly unsigned. Before it, an operator must back up the actual source and production target, run the importer against that isolated target, reconcile every production record and relationship, restore the provider backup, and approve deployment configuration. Never run the test suite against a production database.

Rollback: stop API traffic, restore `TRIMTIME_STORAGE=json`, restart against the unchanged JSON source, and retain PostgreSQL for investigation. If PostgreSQL has accepted writes after cutover, do not switch back blindly; reconcile those writes first.
