# Master coding-agent instructions

Act as a professional full-stack engineer. Build NexusChat, a real Node.js + Express + TypeScript / React / MongoDB / Socket.IO application from this specification. No AI, no paid API. No fake auth, fake users, canned replies, fake message delivery, fake storage or unimplemented core controls. Implement first locally, then tests, then Docker and CI, then free Render + Atlas deployment. Do not provision paid services/send invites externally or publish without explicit approval.

## Sequence
1. Scaffold monorepo, lock dependencies, enforce TypeScript strict, eslint, environment schema, DB connection/indexes, health checks.
2. Real auth/session/CSRF/cookie/logout/security tests, contacts, groups, scoped access.
3. Message domain, database TTL, expiration filters, send/retry, edit/delete and receipts. Build integration tests before UI.
4. Socket.IO authenticated connection, live invalidation/presence/typing, reconnection. UI design and real two-account demo; responsive, accessible, no mock success.
5. Run all unit, integration, Playwright plus actual five-minute tests using normal MongoDB service. Fix actual failures; log real outputs. Optional media/reactions only after core.
6. Copy/adapt Dockerfiles, Compose and workflow templates. Verify local container and CI. Deploy to Render/Atlas only after local gates and user authorization. Record URL only if deployed.

## Quality
Separate routes from domain services/repository; shared validations; no overengineered microservices. Named functions, maintainable modules, typed DTOs, consistent errors, media limits, no unsafe strings, no secret logging. Use UTC server time, immutable expiresAt and correct TTL index, no message content outside messages collection. Database is authoritative. No permanent message cache. Fail closed on membership/session/expiry. Keep documentation/API/event spec consistent and versioned. No skipped critical tests, no excessive abstractions, no dummy results. Use real test fixtures isolated from dev/prod. Keep production registration restricted until verification/recovery/moderation implemented.

## Deliverables
Working source, lockfiles, README, .env.example, setup and deploy guides, actual verified diagrams, OpenAPI, tests, screenshots of actual app, observed test results, limitations. Do not invent performance metrics.

## Resume (only after implementation)
NexusChat — Real-Time Ephemeral Communication Platform | React, TypeScript, Node.js, Express, Socket.IO, MongoDB, Docker
- Built secure authenticated direct and group messaging with real-time event-driven delivery, typing/presence and read receipts.
- Implemented five-minute message lifecycle using MongoDB TTL plus server/client expiry enforcement, idempotent retry, reconnect recovery and automated integration/E2E testing.
Be ready to discuss Socket.IO vs REST, auth/session, CSRF, TTL vs logical expiry, retries and delivery, indexing, single-process limitations, privacy and free cloud cold start. Do not claim exactly-once delivery, instant physical erasure, E2EE or production scale.
