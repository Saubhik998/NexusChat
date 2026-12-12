# Verification record

Executed on 12 December 2026 with Node.js 24.24.0, the Windows MongoDB 8 service, Chromium, and the Docker Desktop Linux engine. Native browser and backend tests ran in disposable MongoDB databases. Docker acceptance ran in its own Compose project with a separate volume.

## Checks

| Check | Observed outcome |
| --- | --- |
| Native development startup | Verified the regular Windows frontend and backend with generated local configuration and passed both readiness probes. |
| Backend ESLint, TypeScript, and build | Passed. |
| Backend Vitest with real MongoDB | 10 passed. Covered session rotation, password verification, CSRF and Origin checks, logout and absolute expiry, contact and group authorization, the 20-member cap, group access after a direct block, concurrent sends and edits, cursor pagination, receipts, tombstones, rate limits, and failure on a MongoDB-rejected insert. |
| MongoDB TTL | Verified separate message and session TTL indexes. The final run observed the message fixture physically removed about 46 seconds after its deadline. |
| Frontend ESLint, TypeScript, Vitest, and production build | Passed. Four unit cases cover clock synchronization, tab resume, deadline boundaries, and expiration of history, unread, preview, and invite data. |
| Native Chromium | Two end-to-end tests passed, including the 5.1-minute real-time expiry test on two clients and a late reconnect. |
| Docker Compose | All three services passed readiness. Both Chromium tests passed through Nginx, including the WebSocket upgrade and the real five-minute expiry and late reconnect test. A separate proxy check confirmed that the test query was absent from Nginx logs. |
| Backend process restart | Two actual Node process restarts preserved the active session and live message deadline. An expired fixture was omitted after restart. |
| Combined Render image | Built and passed the multi-account browser journey through local HTTPS. Verified the production beta signup, WebSocket upgrade, HttpOnly and Secure cookies, SameSite=Lax, and no-store API and index responses. |
| Dependency checks | Both npm dependency audits reported zero known vulnerabilities during verification. |
| Contracts and diagrams | OpenAPI passed Redocly's minimal lint rules. Compose and Render parsed as YAML. All four GitHub Actions workflows passed actionlint, and all six diagrams rendered successfully from DOT. |

The test for a rejected insert intentionally provokes one sanitized `SERVICE_UNAVAILABLE` server event. The client gets an error acknowledgement, and MongoDB stores no message for that attempt.

## Requirement coverage

| Blueprint area | Implementation and evidence |
| --- | --- |
| Accounts and contact requests | Argon2id credentials, normalized unique identities, eight-hour MongoDB sessions, exact username lookup, directed request acceptance, block and unblock. Both browser and MongoDB integration tests use separate real accounts. |
| Direct and group access | Accepted-contact direct threads, explicit group invitations, owner and admin permissions, member removal and rejoin history cutoff. An unrelated account cannot open the chat. |
| Live messaging | Metadata invalidation, authorized live history, send retry IDs, replies, sender-only edit and delete, typing, and delivered and read receipts. Browser tests cover offline recovery within the live window. |
| Expiration | A server-owned five-minute deadline, live read and write filters, ephemeral previews and unread counts, in-memory browser state, and physical MongoDB TTL deletion. Native tests verify both browsers at the real deadline. |
| UI and accessibility | Chat, contact, group, and settings screens, keyboard send, named controls, modal focus, connection states, and viewport checks at 360, 768, and 1440 pixels. Screenshots were captured from the running app. |
| Release | Locked packages, environment examples, native setup, Docker and Render images, Compose, GitHub Actions, typed OpenAPI, Socket.IO contract, and six architecture diagrams. |

## Scope and deployment status

The release includes text messages. Attachments, emoji reactions, owner transfer, avatar upload, and broader public account safeguards are deferred. NexusChat runs as a single service process. In-memory rate limits reset on restart, and messaging uses server-side readable storage during the live window.

GitHub Actions runs the three checks in the private NexusChat repository. Consult the commit-specific workflow runs for remote results. Render and Atlas provisioning requires access to the chosen accounts, and the hosted smoke test follows deployment.
