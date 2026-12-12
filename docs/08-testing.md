# Local acceptance before deployment

Unit: expiry at t<300000 and t>=300000, server time, reply resolution, schema validation, password verification, canonical direct pair, permission matrix, retry idempotency, receipt monotonicity, no expiry extension, stale edit, presence counts, unread calculation. Frontend Vitest: countdown, cache purge background-resume, ack failures, reconnect, empty/loading/error, keyboard accessibility.

Integration (real MongoDB, Supertest and socket.io-client): create isolated DB per run; drop only when name starts nexuschat_test_; never touch dev/prod. Register actual credentials, duplicate user/email, wrong password, session expiry/logout/reuse, CSRF and origin, rate limit, access to other conversations and files, blocked contacts, group invite acceptance, member removal and rejoin history cutoff. Two sockets, send+persist+ack+invalidate+fetch, receipt from recipient only, group cardinality, simultaneous retry (one persisted message), failed DB does not acknowledge success, socket disconnect between insert and ack, edit revision race, expired read/update/attachment denied even before TTL deletes, TTL physical removal poll, reconnect within vs after lifetime; no leaked message in logs. No fake production data; fixtures are isolated testing only.

Playwright saves artifacts and its HTML summary under a unique run directory in `frontend/test-results/` and `frontend/playwright-report/`. To open a report, from `frontend` run `npx playwright show-report playwright-report/<run-directory>`.

Playwright: actual UI two contexts (Alice/Bob), contact accept, text, typing, offline/reconnect, read receipts, edit and delete, group create/accept/remove, unauthorized Charlie, UI expires both devices after 5 minutes and reload shows nothing. Full five-minute test separate slow suite; set timeout >= 420s. Test 360px/768px/1440px. No intercepted response in critical journey. Optional attachment tests verify binary/size/security/expiry. Use native E2E isolated DB and E2E_BASE_URL with ephemeral compose DB for CI. Ensure test harness never hits production unless explicitly manual smoke.

Commands after code:
    cd backend
    npm ci
    npm run lint
    npm run typecheck
    npm run test
    npm run build
    cd ../frontend
    npm ci
    npm run lint
    npm run typecheck
    npm run test
    npm run build
    npm run test:e2e
Run manual five-minute smoke with actual DB inspection (mongosh: db.messages.find(...), getIndexes()); avoid printing private messages. Record actual outcomes. Check browser reload and process restart; Mongo persists only still-live content. Only when all core checks pass build containers, smoke with 2 users, push repo, CI, then deploy. No invented test results or claims.
