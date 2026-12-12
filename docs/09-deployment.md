# Deployment

NexusChat runs as one Express and Socket.IO process backed by MongoDB. The hosted image also serves the compiled frontend on the same HTTPS origin. Multiple app replicas would require changes to coordination, socket routing, presence, and rate limiting.

## Local containers

```powershell
node scripts/setup-local.mjs
docker compose up --build --wait
docker compose ps
```

Open [http://localhost:8080](http://localhost:8080). The Compose services use independent frontend and backend Dockerfiles. Nginx proxies HTTP and the Socket.IO upgrade to Express. The frontend binds to loopback, and the MongoDB service stays on the internal network. The Compose volume is separate from the Windows MongoDB service.

Use `docker compose down` to stop the stack while retaining its database. For acceptance testing, use a disposable database, distinct Compose project, and separate port. The integration workflow does this with a per-run project.

## GitHub Actions

The checked-in workflows run frontend, backend, and browser integration checks on pull requests and main. Backend CI uses a real MongoDB service. Integration CI builds the Compose stack and runs both browser tests, including the full five-minute check.

The publish workflow reruns those gates. After a manual dispatch confirming native and container acceptance, a passing run on `main` builds `Dockerfile.render` and publishes a commit-SHA tag to the repository-scoped GHCR package. The package name includes the GitHub repository ID, and the image records the source URL and commit. The workflow summary shows the complete image reference. Render deployment is a separate manual step.

## Render and MongoDB Atlas

1. Push the tested branch to an authorized GitHub repository and verify the workflows there.
2. Create an Atlas Free cluster and a database user limited to read/write access to `nexuschat_prod`. Add the authorized Render service's outbound addresses to Atlas Network Access. Use the Atlas TLS URI and supply the database name explicitly. [Render Atlas integration](https://render.com/docs/connect-to-mongodb-atlas) · [Atlas connection guide](https://www.mongodb.com/docs/atlas/connect-to-database-deployment/)
3. Import `render.yaml` or create a Free Docker web service from the tested branch. Use `Dockerfile.render`, root build context, and `/health/ready`. Keep automatic deploys off. [Render Blueprint reference](https://render.com/docs/blueprint-spec)
4. Set `MONGO_URI`, a private `REGISTRATION_CODE` of at least 16 characters, and the exact HTTPS `APP_ORIGIN`. The Blueprint generates `SESSION_SECRET`, or you can set a 32-byte or longer random secret. Set `TRUST_PROXY_HOPS=1` only after confirming that the service receives requests through a single trusted ingress hop. Production cookies require HTTPS and correct forwarded-protocol handling.
5. Deploy the tested revision. Confirm readiness, secure cookies, Socket.IO, and messaging from two networks. Verify expiry and the MongoDB index without logging message bodies. Use an earlier tested revision for rollback.

Render Free services can sleep and cold-start. Atlas Free storage and network limits apply. Check the current plan and quotas in both dashboards. The local acceptance record reports which stages were exercised. [Render Free services](https://render.com/docs/free) · [Atlas Free limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/)
