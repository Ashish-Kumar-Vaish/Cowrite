<p align="center">
  <img src="client/public/cowrite_banner.png" alt="Cowrite" width="100%" />
</p>

Cowrite allows multiple users to edit documents concurrently without merge conflicts. It uses a decoupled architecture separating the user interface from the underlying synchronization engine, allowing for real-time collaboration with persistent database storage.

Conflict-free editing is powered by Yjs (CRDT) over WebSockets via Hocuspocus, with document state persisted to Postgres and live sessions coordinated through Redis.

## Live Demo

- App: https://cowritebyashish.vercel.app

The backend runs on a free tier that sleeps after 15 minutes without traffic, so the first request after idle can take about a minute while the server starts. PDF export is disabled on the hosted demo (see [Known Tradeoffs](#known-tradeoffs)).

## Architecture

```mermaid
%%{ init: { "flowchart": { "rankSpacing": 70, "subGraphTitleMargin": { "top": 5, "bottom": 12 } } } }%%
flowchart TB
Client["Client (React + Tiptap)"]

subgraph Server ["server container, one Node process"]
    API["Express API :3000"]
    WS["Hocuspocus WS :1234"]
end

Postgres[("Postgres")]
Redis[("Redis")]
Gemini["Gemini API"]
Cloudinary["Cloudinary"]
Playwright["Playwright (PDF export)"]

Client -- REST --> API
Client -- "Yjs over WS" --> WS

API --> Postgres
API --> Redis
API --> Gemini
API --> Cloudinary
API --> Playwright

WS -.-> Postgres
WS -.-> Redis

%% dotted = Hocuspocus writing doc state back on debounce/disconnect
%% Postgres: users, documents, versions, comments, collaborators, views, shared links, access requests, refresh tokens
%% Redis: rate limiter, JWT blacklist, encrypted refresh grace cache, revoked-family markers, Hocuspocus pub/sub extension
```

## Stack

- **Frontend:** React, TypeScript, Tiptap, Yjs, TailwindCSS
- **Backend:** Node.js, Express, Hocuspocus, Prisma, Helmet, Playwright
- **Testing:** Vitest
- **Database:** PostgreSQL
- **Cache:** Redis
- **Storage:** Cloudinary
- **AI:** Gemini API
- **Hosting (all free tier):** Vercel (frontend), Render (backend, Docker), Neon (Postgres), Upstash (Redis)
- **Edge routing:** Caddy reverse proxy inside the backend container

## Features

- Real-time collaborative editing with live cursors
- Role-based access (Owner, Editor, Viewer, Anonymous)
- Users can request access to a private document, owners approve or deny
- Version history with change summaries
- Comments and annotations
- AI-powered writing improvement using a user-supplied Gemini API key
- Export documents to PDF and DOCX
- Public/private documents with shareable, role-scoped invite links
- Recently viewed documents, tracked per user
- JWT access tokens with rotating httpOnly refresh cookies, CSRF origin validation, encrypted Redis refresh grace cache, and token blacklisting
- Live-synced document titles, permissions, and comments over Yjs metadata
- Rate limiting on auth, AI, search and export endpoints (including per-account login throttling)
- HTTP security headers via `helmet` and server-side WebSocket permission revocation

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="client/public/screenshots/dashboard.png" alt="Dashboard" />
        <p align="center">
            <sub>Dashboard</sub>
        </p>
    </td>
    <td width="50%"><img src="client/public/screenshots/editor.png" alt="Collaborative editor" />
        <p align="center">
            <sub>Collaborative editor</sub>
        </p>
    </td>
  </tr>

  <tr>
    <td width="50%"><img src="client/public/screenshots/account-settings.png" alt="Account settings" />
        <p align="center">
            <sub>Account settings</sub>
        </p>
    </td>
    <td width="50%"><img src="client/public/screenshots/landing.png" alt="Landing page" />
        <p align="center">
            <sub>Landing page</sub>
        </p>
    </td>
  </tr>
</table>

## Local Development

### Prerequisites

- Docker Desktop

### Setup

```bash
git clone https://github.com/Ashish-Kumar-Vaish/Cowrite.git
cd Cowrite

cp client/.env.example client/.env
cp server/.env.example server/.env
# fill in the values in both .env files

docker compose up --build
# or use -d for detached mode

docker compose exec server npx prisma migrate dev
```

- Client: `http://localhost:5173`
- API: `http://localhost:3000`
- WebSocket collaboration: `ws://localhost:1234`

`--build` and migrations are only needed on first run or after changing dependencies/schema. Plain `docker compose up` or `docker compose up -d` covers everyday restarts.

### Testing

Tests run against Postgres and Redis directly (not inside Docker), using `server/.env.test`. The compose file exposes Postgres on host port `5433`, so with the stack running:

```bash
cd server
createdb -h localhost -p 5433 -U postgres Cowrite_test
npm test
```

Migrations are applied automatically before the suite runs. AI tests mock the Gemini SDK, so no API key or network access is needed. There are 291 tests across 12 files. Export (PDF/DOCX) and avatar upload are not covered, since they require a real Playwright browser install and real Cloudinary credentials respectively.

The suite logs every rejected request at `WARN`/`ERROR` level (403s, 409s, and the simulated 500/503 Gemini failures in the AI tests). That's expected. Those are the negative-path tests asserting access control and error handling actually work, not failures. Look at the final `Test Files` / `Tests` summary line, not the log noise above it.

A Yjs performance benchmark is also available:

```bash
npm run benchmark
```

Expect 50-client concurrent merges to be noticeably slower (~2-3 ops/sec, hundreds of ms) than single inserts (thousands of ops/sec). That's the CRDT merge cost scaling with concurrent client count, not a regression.

## Environment Variables

### Server

| Variable                    | Description                                             |
| --------------------------- | ------------------------------------------------------- |
| `PORT`                      | HTTP API port                                           |
| `WS_PORT`                   | WebSocket collaboration port                            |
| `DATABASE_URL`              | PostgreSQL connection string                            |
| `REDIS_HOST`                | Redis host                                              |
| `REDIS_PORT`                | Redis port                                              |
| `REDIS_PASSWORD`            | Redis password (optional)                               |
| `REDIS_URL`                 | Full Redis URL (optional)                               |
| `REDIS_TLS`                 | `"true"`/`"false"` for Redis TLS (optional)             |
| `JWT_SECRET`                | Min 32 characters                                       |
| `ENCRYPTION_KEY`            | AES-256-GCM secret (optional, falls back to JWT_SECRET) |
| `ACCESS_TOKEN_EXPIRES_IN`   | Access token expiry (15m)                               |
| `REFRESH_TOKEN_TTL_DAYS`    | Sliding refresh token lifetime in days (30)             |
| `ABSOLUTE_SESSION_TTL_DAYS` | Max absolute session lifetime in days (90)              |
| `FRONTEND_URL`              | Client URL for CORS and CSRF origin checks              |
| `CLOUDINARY_CLOUD_NAME`     | Cloudinary cloud name                                   |
| `CLOUDINARY_API_KEY`        | Cloudinary API key                                      |
| `CLOUDINARY_API_SECRET`     | Cloudinary API secret                                   |

### Client

| Variable           | Description                                          |
| ------------------ | ---------------------------------------------------- |
| `VITE_BACKEND_URL` | Backend API base URL (your Vercel URL in prod)       |
| `VITE_WS_URL`      | WebSocket server URL (`wss://<render-host>` in prod) |

## Deployment

The hosted demo runs entirely on free tiers: Vercel (frontend), Render (backend), Neon (Postgres) and Upstash (Redis).

```mermaid
%%{ init: { "flowchart": { "rankSpacing": 70, "subGraphTitleMargin": { "top": 5, "bottom": 12 } } } }%%
flowchart TB
Browser["Browser (React SPA)"]

subgraph Vercel ["Vercel"]
    Static["Static frontend build"]
    Rewrite["/api/* rewrite proxy"]
end

subgraph Render ["Render free web service (one Docker container)"]
    Caddy["Caddy on the public PORT"]
    API["Express :3000"]
    WS["Hocuspocus :1234"]
end

Neon[("Neon Postgres")]
Upstash[("Upstash Redis")]

Browser -- "loads app" --> Static
Browser -- "HTTPS /api/*" --> Rewrite
Rewrite --> Caddy
Browser -- "WSS upgrade" --> Caddy
Caddy -- "/api/*" --> API
Caddy -- "everything else" --> WS
API --> Neon
API --> Upstash
WS -.-> Neon
WS -.-> Upstash
```

### Why a reverse proxy

The server runs two listeners in one process: the Express REST API on port 3000 and the Hocuspocus WebSocket server on port 1234. Most container hosts, including Render, expose a single public port per service.

Instead of changing the application code, a Caddy process runs in the same container and listens on the platform's public `PORT`. It routes by path:

- `/api/*` goes to Express on `localhost:3000`
- everything else, including WebSocket upgrade requests, goes to Hocuspocus on `localhost:1234`

Because Vercel and Render are on different root domains, `client/vercel.json` rewrites `/api/*` through Vercel so refresh cookies stay first-party (preventing browsers from blocking them as third-party cookies on reload). In production, `VITE_BACKEND_URL` points to the Vercel URL while `VITE_WS_URL` points directly to `wss://<render-host>`.

Caddy also sets `trusted_proxies static private_ranges` so `X-Forwarded-For` is preserved, and Express uses `trust proxy = 5` in production to resolve the real client IP through the `Vercel → Cloudflare → Render → Caddy` proxy chain for per-IP rate limiting.

Render is configured with `/api/health` as its Health Check Path so deploys wait until Express is actually ready before marking the service live.

The relevant files are `client/vercel.json`, `server/Caddyfile`, and `server/Dockerfile.render`. The default `server/Dockerfile` is for local development only.

## Known Tradeoffs

- Account deletion cascades owned documents with no collaborator warning, which avoids orphaned documents with no owner.
- Rate limiting and the JWT blacklist fail open if Redis is down, which avoids blocking all traffic during a Redis outage at the cost of temporarily bypassing limits and logout checks.
- Already-open WebSocket connections aren't killed immediately on logout. Logged-out tokens are rejected on the next reconnect or token sync (at most ~15 minutes).
- Server-side WebSocket permission revocation inspects `hocuspocus.documents` in memory, so it applies per Node instance. This is fine for Render's single container. Horizontal scaling would need Redis pub/sub coordination.
- Rate limiting uses fixed windows, allowing ~2x burst at window boundaries. Auth limiters key by IP, so users behind a shared NAT share one quota. Login also rate-limits per account (`identifier`), which stops rotating-IP brute force but counts email and username separately and lets someone intentionally lock an account for 10 minutes.
- User lookup by email can reveal whether an account exists. This is inherent to the global collaborator invite search, and the risk is mitigated through rate limiting.
- If `ENCRYPTION_KEY` is not set, AES-256-GCM encryption for Gemini API keys and the refresh grace cache derives its key from `JWT_SECRET`. Set a dedicated `ENCRYPTION_KEY` in production for proper key separation. Only `enc:v1:`-encrypted Gemini keys are accepted (legacy plaintext values are rejected).
- Viewer comments save selected text and position snapshots in Postgres rather than mutating Yjs marks, because viewers have read-only WebSocket connections.
- PDF export runs with a concurrency cap (2 renders at a time), a 15s queue wait timeout (`503` when busy), and 15s render timeouts to prevent one shared Chromium instance from exhausting memory.
- Hosted demo: PDF export is disabled and returns `503`, because headless Chromium does not fit in the 512 MB free instance and `Dockerfile.render` leaves it out. DOCX export works, and PDF export works with the local Docker setup. The free backend sleeps after 15 minutes idle, and startup takes roughly a minute because the server runs TypeScript directly with `tsx`.

## Future Improvements / TODOs

- No forgot-password flow, requires an email provider.
- CRDT state and version snapshots grow unboundedly over long edit history.
- Pre-compile server TypeScript (`npm run build` → `node dist/server.js`) in `Dockerfile.render` for faster cold starts.
- Store Cloudinary `public_id` in the DB instead of parsing it from the avatar URL on cleanup.
- Use Yjs relative positions so viewer comment highlights anchor cleanly across edits.
- Enforce max WebSocket connections per document/user and max payload size.
- Disconnect active WebSocket connections immediately on logout across tabs.
- Add GitHub Actions CI for tests and client builds.
- Implement OAuth login flow, allowing users to sign in with Google, GitHub, etc.
- Add more toolbar buttons, like align left/right, insert table, etc.
- Add more AI features, like summarization, grammar correction, etc.
- Add more UI components, like a live chat feature, a file upload feature, etc.
- Create dark theme toggle, bookmarks, favorites, folders, etc.
- Add edit/update comment in UI, API exists already.
- Add tooltips to various UI elements like truncating text, toolbar buttons, etc.
- Add aria labels properly.
- Add live collaborator role update dropdown.

## Contributing

Contributions are welcome! Please open an issue or submit a pull request.
