# NexusChat

NexusChat is an authenticated text messenger for direct and group conversations. Each message is available for five minutes from server creation. NexusChat removes it from chats, replies, previews, and unread counts at expiry. MongoDB removes the stored record asynchronously.

**Stack** · React, TypeScript, Tailwind CSS, Vite, TanStack Query, Express, Socket.IO, MongoDB, Mongoose, Node.js 24, Vitest, Playwright, Docker, and GitHub Actions.

## Run on Windows

Start MongoDB 8 locally on port 27017. From the project directory using Node.js 24, generate local configuration files and install the locked dependencies.

```powershell
node --version
node scripts/setup-local.mjs
npm --prefix backend ci
npm --prefix frontend ci
```

Run each command in a separate terminal.

```powershell
npm --prefix backend run dev
npm --prefix frontend run dev
```

Open [NexusChat](http://localhost:5173). Use two browser profiles or one normal and one private window to register two accounts. In Contacts, search for an exact username, send a request, and accept it from the other account. The backend exposes [readiness](http://127.0.0.1:5000/health/ready). The app starts with an empty workspace for each new account.

## Run in Docker

With Docker Desktop running, use the generated root `.env` and start the three-service stack.

```powershell
node scripts/setup-local.mjs
docker compose up --build --wait
```

Open [NexusChat in Docker](http://localhost:8080). Compose binds the frontend to loopback and keeps MongoDB on the internal network. `docker compose down` stops the stack and preserves its MongoDB volume.

## Verify

Run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` in both package directories. Backend tests use a disposable database on the installed MongoDB service.

```powershell
cd frontend
npx playwright install chromium
npm run test:e2e
```

Playwright starts the app natively with its own MongoDB database. The suite includes a five-minute expiry test. For an isolated Compose environment, set `E2E_BASE_URL` to the stack's loopback URL and select a disposable MongoDB database and Compose project.

## Documentation

- [Verification results and requirement coverage](docs/11-verification.md)
- [Implemented HTTP contract](contracts/openapi.yaml) and [Socket.IO events](contracts/realtime.md)
- [Windows setup](docs/07-windows-local.md), [test design](docs/08-testing.md), and [deployment](docs/09-deployment.md)
- [Message lifecycle](docs/05-expiry.md) and [data retention](docs/10-data-privacy.md)
- Workspace screenshots from real Playwright accounts · [desktop](docs/screenshots/desktop-chat.png), [mobile](docs/screenshots/mobile-chat.png), [sign-in](docs/screenshots/sign-in.png)

The supported release is text-only. Attachment uploads, reactions, owner transfer, email verification and recovery, and public moderation are outside this release. Hosted use is intended for a restricted beta. Screenshots, recipient copies, and provider backups can outlive message expiry. The server can read messages during their live window.
