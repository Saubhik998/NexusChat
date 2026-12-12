# Data model and API

MongoDB 8, database nexuschat_dev / nexuschat_prod; tests use unique nexuschat_test_<runId>. Mongoose schemas strict, JSON DTOs exclude internal IDs/secrets/bytes. ObjectIds as validated strings; timestamps UTC. Mongo index definitions in contracts/mongo-indexes.js.

- users: _id, usernameNormalized unique, emailNormalized unique, displayName, passwordHash, status, presenceEnabled, createdAt. Never expose email/hash to others.
- sessions: connect-mongo session records with expires index; store session userId, csrf token, absolute expiry. Configure TTL according to package behavior; inspect actual index; never apply message TTL.
- contacts: canonical sorted pairKey unique, userIds[2], requesterId, state Pending/Accepted/Declined, blockedBy[] (one or both), updatedAt. Index userIds. Accepted status and empty blockedBy required; blocked pair cannot start DM, unblock not automatically restore accepted relationship (reset state). No cross-user directory dump.
- conversations: _id, type Direct/Group, directKey unique partial index for Direct, name (group only), members[{userId,role Owner/Admin/Member,joinedAt}], pendingInvites[{userId,invitedBy,expiresAt}], mutedBy[], createdAt, revision. Unique canonical pair for DM; member joinedAt on creation; first group creator Owner. No message ID array or persistent preview. Limit 20 group members and 20 pending invites, name 80 chars. Expired invites filtered/pruned, no nested TTL.
- messages: _id, conversationId, senderId, clientMessageId, createdAt, expiresAt, revision, content (max 2000 chars, required for text-only), optional replyToId, deletedAt, recipients[{userId,deliveredAt,readAt}], optional reaction[{userId,emoji}], attachment {mime,size,filename,bytes} optional phase 2. Sender excluded from recipients snapshot (eligible group members at send). Read status filtered to current eligible group members. On rejoin cannot read old messages; group invitees do not get old messages. Sender receipt display "read by N", or direct delivered/read; no notifications for expired/deleted bodies. Index unique triplet for retries; history (conversationId,createdAt descending,_id descending); TTL expiresAt. Receipt writes use conditional atomic update; revision only for edited content, not receipt changes.

## HTTP API (REST, prefix /api)
| Method | Path | Purpose |
|--|--|--|
| GET | /auth/csrf | issue request token |
| POST | /auth/register | real registration |
| POST | /auth/login | establish session |
| POST | /auth/logout | destroy session |
| GET | /auth/me | current identity |
| PATCH | /profile | update name/presence |
| GET | /users/find?username=... | exact username |
| GET | /contacts | contact list/requests |
| POST | /contacts/requests | request user |
| POST | /contacts/{id}/accept | recipient accepts |
| POST | /contacts/{id}/decline | recipient declines |
| POST | /contacts/{id}/block | block |
| POST | /contacts/{id}/unblock | clear actor block |
| GET | /conversations | list with live previews/unread |
| POST | /conversations/direct | get/create accepted DM |
| POST | /conversations/groups | create group |
| GET | /conversations/{id} | authorized details |
| PATCH | /conversations/{id} | rename/mute (validate field-level role) |
| POST | /conversations/{id}/invites | invite accepted contact |
| POST | /conversations/{id}/accept | accept own invite |
| POST | /conversations/{id}/decline | decline own invite |
| DELETE | /conversations/{id}/members/{userId} | remove/leave (role restricted) |
| PATCH | /conversations/{id}/members/{userId} | owner changes role |
| GET | /conversations/{id}/messages | cursor live history |
| POST | /conversations/{id}/attachments | optional multipart send |
| GET | /conversations/{id}/messages/{messageId}/attachment | optional private download |
| GET | /health/live, /health/ready | outside /api |

Messages sent/edit/deleted/read via socket ack (see realtime contract). Contacts/invites list includes actor's own requests; group invite IDs accessible via separate GET /api/conversations/invites for recipients. Responses include serverNow ISO UTC. Message page newest first with cursor (createdAt,_id), max 50, then UI order ascending; use strict keyset condition, no skip. Conversation list cursor by createdAt,_id (stable order; UI can reorder page by live recent activity), max 10; no all-collection dumps. User receives only allowed DTOs. Errors {code,message,requestId}, 400 malformed, 401 session absent, 403 permission denied, 404 inaccessible/expired, 409 unique conflict or stale revision, 422 invalid domain, 429 rate limit, 503 DB failure. All unsafe routes require CSRF; HTTP no-store.
