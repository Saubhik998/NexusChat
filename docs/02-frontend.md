# Frontend UX and implementation

## Visual design
Original modern messenger: deep navy #111827, surface #1B2433, raised panel #293548, indigo #6366F1, text #F8FAFC, muted #A0AEC0, green #34D399 and amber #FBBF24. Prefer calm typography, 8px spacing grid, 12px radii, restrained shadows, visible focus, readable contrast. Light mode optional. Desktop: narrow icon rail 64px, conversation list 320px, flexible chat panel, optional details drawer. Mobile: list or conversation full width; Back button, composer fixed above safe area, keyboard-aware layout. Do not copy another product's branding or exact layout.

## Screens
1. Register/Login: email, username (register only), display name, password, field errors, accessibility; no demo login.
2. Contacts: exact username search (bounded, no email disclosure), send request, accept/decline, block.
3. Chat list: avatars from initials, unread badge derived from live messages, latest nonexpired preview, last timestamp, search by contact/group name. Empty previews read "No active messages".
4. Chat detail: participant and live status, five-minute disappearing-message banner, bubbles with timestamps, remaining countdown, delivered/read status, edit/reply/delete menu. Composer character count, send button, offline state; no send while unauthorized/offline; attachment icon only after implemented. Group read count instead of exposing irrelevant contacts.
5. Group details/invite: member list, authorized actions, confirmations.
6. Account/settings: display name, logout, mute, presence preferences, privacy explanation. Optional account deletion only after safe data cleanup policy.

## React structure and state
src/app/router + providers; features/auth, contacts, conversations, chat, group, settings; shared/ui, api, sockets, expiry, schemas. TanStack Query for server state, React context/local state for UI, one Socket.IO client per signed-in browser context, stable subscriptions with cleanup. No Redux unnecessary. Central fetch wrapper credentials same-origin, CSRF token, typed error. Never store credentials or messages in localStorage/sessionStorage/IndexedDB, service worker cache, URL, analytics or persistent query cache. Use memory only. Clear all cache/socket listeners on logout/account switch.

Load /api/auth/me and /api/auth/csrf. Vite proxy /api and /socket.io (ws:true), use relative paths in all environments. Use query cache keyed by conversation, account and cursor. After connection/reconnect, refresh conversation list and current history. Subscribe before first fetch; reconcile by message ID, dedupe, ignore stale versions. Coalesce invalidation bursts. Respect server time in response and monotonic performance.now elapsed; on resumed tab fetch fresh time and data; purge expired messages from state, previews, reply context, unread counts and open attachment display. Revalidate on reconnect, focus, visibilitychange. Do not extend lifetime by edit, read or retry. Show estimated remaining time, no persistent countdown timers per message (one shared clock). If clock sync unavailable hide uncertain expired content until refresh. No success until server acknowledgement; if disconnected mid-send, show "delivery unknown" and retry same ID only within allowed window. Never auto-send stale offline messages.

Accessibility: keyboard navigation, accessible names, focus trap in drawer/dialog, Enter sends / Shift+Enter newline, scroll-to-bottom only if already near bottom (preserve scroll when paging), reduced motion, ARIA live for new messages without reading entire chat, no color-only receipts. Empty/loading/error/reconnecting/expired states. Test 360/768/1440px layouts.
Open ui-preview/index.html for static design reference; it is not a functioning messaging app.
