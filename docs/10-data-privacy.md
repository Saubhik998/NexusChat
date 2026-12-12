# Data retention, quotas and honest claims

| Data | Lifetime |
|---|---|
| Message body, attachment bytes, reaction, read/delivery receipts, reply IDs | 5 minutes from accepted send (logical expiry; TTL removes physically later) |
| Deleted-by-sender body/bytes | removed immediately from document, tombstone until original expiry |
| Unread badge, last message preview | computed only from live message; no persistent copy |
| Typing | 3 seconds in memory |
| Presence | active sockets only; no durable last seen unless opt-in |
| User, contact, group and conversation records | until account/group removal policy |
| Sessions | 8 hours max, logout revokes |
| Pending group invite | 24 hours logical expiry; prune within group doc |

Five minutes is NOT a guarantee of secure deletion from backups, replicas, browser memory or recipients' screenshots; app has no end-to-end encryption. Default no file downloads retained by app; user downloaded files cannot be recalled. No public production guarantees. Clear client caches and use no-store; don't save message contents in error logs, notification history or profiling. Avoid backing up transient collections deliberately. Monitor DB space and reject when full; don't tell user sent if DB insert failed.

## Official documentation (verified 2026-12-12)
- MongoDB TTL: https://www.mongodb.com/docs/manual/core/index-ttl/
- MongoDB free storage: https://www.mongodb.com/docs/atlas/reference/faq/storage/
- Atlas free plan limits: https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/
- Render Free behavior: https://render.com/docs/free
- Socket.IO delivery guarantee: https://socket.io/docs/v4/delivery-guarantees/

See the verification record for the application checks performed against these platform guarantees.
