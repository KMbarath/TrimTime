# TrimTime Security Audit

## Application security implemented

- Protected API routes require a server-issued, signed bearer access token. Client-supplied `X-Role`, `X-User-ID`, and `X-Salon-ID` headers do not establish identity.
- Access tokens expire after 15 minutes. Refresh tokens are opaque, stored hashed, rotated on use, and revoked by logout or refresh-token reuse. Protected requests check the session and active account in the configured persistence layer.
- OTPs are cryptographically generated, HMAC-hashed at rest, expire after five minutes, are single-use, and have a five-attempt limit. Request limits are three per phone and ten per IP per 15-minute window.
- Development mock authentication is limited to `development` and `test`, requires `TRIMTIME_DEV_AUTH=true`, and is rejected outside those environments. JSON storage is likewise unavailable outside development and tests.
- Production startup requires explicit `NODE_ENV`, PostgreSQL with `sslmode=verify-full`, a 32-byte-minimum signing key, exact HTTPS CORS origins, and HTTPS OTP-relay credentials. Production migrations and JSON imports have explicit opt-in gates.
- Salon membership, role, customer ownership, barber assignment, and branch scope are checked server-side. Branch-limited queue reads require an explicit branch and filter results to that branch.
- Barbers are restricted to operational records assigned to them and their own notifications; they cannot list salon financial, subscription, review, complaint, or administrative records.
- Sensitive administrative writes, including super-admin deletions, write actor audit records transactionally in PostgreSQL. PostgreSQL sessions and authentication state use PostgreSQL in PostgreSQL mode.
- Responses from public salon and barber discovery omit internal owner and user identifiers. Security response headers and configured CORS allowlists are applied.
- JSON load errors other than a missing file now fail visibly instead of silently replacing unreadable data with an empty database.

## Verification

- PostgreSQL, security, provider-adapter, config, and legacy scheduling suites: 43 tests pass when run with `TRIMTIME_PG_TEST_URL` targeting a local disposable database.
- Covered cases include forged identity headers, unauthenticated access, cross-salon access, customer record ownership, branch-scoped queue reads, barber visibility, OTP replay/expiry/attempt limits, refresh rotation/reuse, logout revocation, expired tokens, and scheduling behavior.
- No WebSocket server or Socket.IO implementation is present in the API; websocket authorization tests are therefore not applicable to the current application.
- Frontend production build passed, and the final full test run passed; see `PROGRESS_REPORT.md` for current results.

## Remaining application security defects and limitations

- Password login is not implemented because the application has no password sign-in flow. The existing password hash field is not used for authentication.
- Account creation by OTP creates a customer account. Owner, barber, staff, and super-admin accounts must be provisioned through a trusted administrative process; development role selection is never enabled in production.
- Rate limiting is database-backed for OTP, but general API request throttling, abuse monitoring, and alerting remain deployment/application hardening work.
- Audit rows are not immutable against a database administrator and there is no tamper-evident audit export/retention pipeline.
- The current HTTP compatibility API still has broad response contracts; review any new endpoint before exposing additional data or roles.

## External provider and deployment requirements

- Configure an actual HTTPS OTP delivery relay using `OTP_DELIVERY_URL` and `OTP_DELIVERY_TOKEN`. A generic relay adapter is implemented, but no MSG91/Twilio-specific integration or live provider account is configured or verified.
- Production must use PostgreSQL, a high-entropy `AUTH_TOKEN_SECRET` of at least 32 bytes, `CORS_ORIGINS`, TLS at the hosting edge, managed secrets, restricted database credentials/network access, monitoring, and tested backup/restore.
- Production data has not been imported or reconciled, and production infrastructure, backups, restore, and incident recovery have not been verified. No production cutover or readiness claim is made.
