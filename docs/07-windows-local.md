# Native Windows setup

NexusChat requires Node.js 24 and access to MongoDB 8. Docker Desktop is needed for the container stage. Native development and testing use the installed Windows MongoDB service.

## Verify the tools

```powershell
node --version
npm --version
Get-Service MongoDB
Test-NetConnection 127.0.0.1 -Port 27017
```

If the service is stopped, start MongoDB through Windows Services or use `Start-Service MongoDB` from a terminal with service permissions. Confirm that port 27017 is reachable before starting the backend.

## Install and start

From the repository root, run the setup script to generate separate random secrets for the backend and Compose. Existing environment files are preserved.

```powershell
node scripts/setup-local.mjs
npm --prefix backend ci
npm --prefix frontend ci
```

In the first terminal run `npm --prefix backend run dev`. In the second run `npm --prefix frontend run dev`. Visit [the frontend](http://localhost:5173) and check [backend readiness](http://127.0.0.1:5000/health/ready).

The `backend/.env.example` file documents each development value. The defaults use `nexuschat_dev`, the Express listener at `127.0.0.1:5000`, and the exact browser origin `http://localhost:5173`. Vite proxies `/api`, `/health`, and `/socket.io`. Keep the browser hostname consistent with `APP_ORIGIN`.

## Try it with two accounts

Open a normal and private window. Register separate accounts, send a contact request by exact username, accept it in the second window, and open the chat. Verify a message, typing, and the sender's read status. Switch one window offline and send another message. Reconnect while it's live, then repeat after five minutes. The two-window flow is also covered by [Playwright](08-testing.md).

## Troubleshooting

- Check `Get-NetTCPConnection -LocalPort 5000,5173,27017` if a port is in use.
- A `503` readiness response means MongoDB is unavailable to the backend. Check the local service and `MONGO_URI`.
- A `403` Origin response means the browser URL and `APP_ORIGIN` disagree. Use the exact host, scheme, and port.
- For realtime problems, check the browser's network panel for a Socket.IO request and WebSocket upgrade. Reload after changing configuration.
- Use Node 24 and `npm ci` when reinstalling. Argon2 uses a Windows prebuilt binary when available.
