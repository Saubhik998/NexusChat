# Product scope

NexusChat is a private, real-time communication platform with a fixed 5-minute lifetime per message measured from successful server creation. Designed as a resume-ready MERN project, not a fake chat demo or exact copy of another app.

## Must-have release
- Register using unique username, email, display name and password; real password hashing, sign-in, sign-out and account sessions.
- Find real users by username; send/accept/decline contact requests, block users, direct chat only after accepted contact.
- Create groups with existing accepted contacts; admin/member roles, invite and remove members, leave group, rename group; owner cannot remove themselves until transfer (transfer outside MVP). Group joining explicit via invitation.
- Direct/group messages, replies by ID, text editing/deletion by sender, live delivery, read acknowledgements, typing indicators, online/offline status restricted to accepted contacts, last seen (optional toggle, default off), unread counts, mute and in-app alerts.
- Five-minute lifetime for all message content and associated metadata. No expired messages appear anywhere. Text, replies, reactions, receipts, unread counts, search previews and optional files obey same lifetime.
- Permanent contact relationships, profiles, group membership and conversation IDs; chat view may be empty after five minutes.
- Persistent message history only within the live window, cursor pagination, reconnect/reload recovery. No delivery of expired messages to offline users.
- Profile initials (real display name); optional avatar upload deferred. No fake accounts or canned responses.
- Native local runs, tests, container smoke, then cloud.

## Phase 2 after text core passes
Small image/document attachments (see docs/05-expiry.md, strict limit) and emoji reactions, using Mongo only; no separate object storage and no fake upload UI. Avoid large media, voice/video, E2EE, push/email, AI, custom domains, large-scale architecture. Not a production secure messenger: no E2EE, screenshots/copies possible. For public signups add verified emails, account recovery, reporting and abuse moderation before opening the app broadly. Initial release is a small restricted portfolio beta.

## Real demonstration (not seeded)
In two private browser contexts register Alice and Bob using actual UI. Alice sends a contact request; Bob accepts. Alice opens a direct chat, sends text, Bob receives it instantly, typing appears, Bob views it, Alice sees read status. Bob disconnects; Alice sends another message. Bob returns within five minutes and receives it; then repeat and reconnect after expiration, see nothing. Test edit near expiry, simultaneous send/retry, reload, browser sleep, unauthorized user Charlie, group invite/member removal and TTL deletion. Use a real MongoDB. No hardcoded messages, simulated success or default users.
