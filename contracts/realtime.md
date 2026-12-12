# Socket.IO v4 contract

The default namespace uses `/socket.io/`. The browser sends its same-origin session cookie and a fresh `auth.csrfToken` fetched from `GET /api/auth/csrf`. The transport checks Origin and the application checks the session and CSRF token. Events validate the current session and conversation access.

Acknowledgements are `{ ok: true, data, serverNow }` or `{ ok: false, error: { code, message }, serverNow }`. Dates are UTC ISO 8601. Message send and edit return the authorized Message DTO from the [HTTP contract](openapi.yaml).

| Client event | Payload | Acknowledgement |
| --- | --- | --- |
| `message:send` | `conversationId, clientMessageId, clientAttemptAt, content, replyToId?` | Persisted message. A valid duplicate returns the existing live message and deadline. |
| `message:edit` | `conversationId, messageId, revision, content` | Edited live message with incremented revision and original deadline. |
| `message:delete` | `conversationId, messageId, revision` | `{ id, deleted: true, revision }`. Body and reply ID are removed immediately. |
| `message:delivered` | `conversationId, messageId` | `{ id, recorded: true }` for the caller's own receipt. |
| `message:read` | `conversationId, messageId` | `{ id, recorded: true }`. Read implies delivery. |
| `typing:start` or `typing:stop` | `conversationId` | `{}`. Typing expires in three seconds. |

`clientMessageId` is a UUID and `clientAttemptAt` is epoch milliseconds. A first attempt must be no older than 60 seconds or more than 5 seconds ahead of the server. An unconfirmed send can be retried in that window using the original ID and attempt time. An expired, deleted, or inaccessible message cannot be retrieved by retry.

| Server event | Payload | Browser action |
| --- | --- | --- |
| `conversation:changed` | `{ conversationId, reason, serverNow }` | Refetch authorized details and live history. Reasons are `created`, `details`, `message`, `edit`, `delete`, and `receipt`. |
| `contacts:changed` | `{}` | Refresh contacts, group invitations, and current conversation authorization. |
| `presence:changed` | `{ userId, online, serverNow }` | Refresh presence for accepted contacts. |
| `typing:changed` | `{ conversationId, userId, isTyping, serverNow }` | Update ephemeral typing state for the current conversation. |

Message content is returned by authorized REST reads and sender acknowledgements. Invalidation events carry metadata only. Conversation history is recovered by fresh reads after reconnect and browser resume. The server disconnects sessions after revocation or expiration. Expired message operations return `MESSAGE_EXPIRED_OR_MISSING`, revisions can return `STALE_REVISION`, and rate limits return `RATE_LIMITED`.
