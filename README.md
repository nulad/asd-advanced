# Multi-Line Dialer + CRM (Advanced Track)

A simulated **2-line power dialer** over a batch of SME clinic leads (Singapore),
writing CRM activity records as calls resolve. Built for the AI Sales Doctor
engineering take-home (Advanced track).

No real telephony and no real CRM — both are **mocked** inside the backend, with
real integration (Twilio, a production CRM) noted as roadmap. See
[`NOTES.md`](./NOTES.md) for design tradeoffs, AI-tool usage, and roadmap.

**Live demo:** https://asd-advanced-dialer.fly.dev/

---

## Stack

| Layer    | Choice |
|----------|--------|
| Backend  | Node + TypeScript, Express 5 |
| Storage  | `better-sqlite3` in `:memory:` mode (real SQL, wiped on restart) |
| Frontend | React + Vite + TypeScript, React Router (HashRouter) |
| Tests    | Vitest — backend integration + React Testing Library |
| Deploy   | Single Fly.io app (Node serves the built React bundle, same origin) |

---

## How it works

1. **Create a session** — pick leads and `POST /sessions`. This only persists an
   ordered dial queue (`status: CREATED`); no calls, timers, or CRM writes yet.
2. **Start it** — `POST /sessions/:id/start` flips the session to `RUNNING` and
   begins the backend-driven dialing loop.
3. **Dialing** — up to **2 calls ring concurrently**. Each rings ~2–6s, then
   resolves via weighted random outcome (`CONNECTED` 30% · `NO_ANSWER` 35% ·
   `VOICEMAIL` 20% · `BUSY` 15%). Freed slots refill from the queue in order.
4. **Winner race** — the first call to hit `CONNECTED` wins: the session records
   `winner_call_id` and the other active line is force-resolved to
   `CANCELED_BY_DIALER`. Simultaneous ties are broken deterministically by
   event-loop order.
5. **CRM sync** — every terminal call upserts a mock CRM contact and writes both
   an app activity (`crm_activities`) and an external activity
   (`mock_crm_activities`). Idempotency is enforced twice: an app-level
   `crm_synced` check plus a `UNIQUE(call_id)` constraint.
6. **Observe** — the frontend polls `GET /sessions/:id` every ~1.5s. The
   simulation is **backend-driven**: it advances on server timers whether or not
   the UI is polling, so calls never get "stuck".

---

## Getting started

### Prerequisites
- Node.js 22+

### Develop (hot reload, two processes)

```bash
# Terminal 1 — backend API on :3000
npm install
npm run dev

# Terminal 2 — Vite dev server on :5173 (proxies API calls to :3000)
cd frontend && npm install && npm run dev
```

Open http://localhost:5173.

### Run the production build (single origin, one port)

```bash
npm run build:all     # builds frontend/dist + dist/ (backend)
npm start             # node dist/index.js → http://localhost:3000
```

The Node backend serves both the API and the built React app on
http://localhost:3000. Override the port with `PORT=8080 npm start`.

### Run via Docker (closest to production)

```bash
docker build -t asd-dialer .
docker run --rm -p 3000:3000 asd-dialer
```

---

## Tests

```bash
npm test              # backend integration + smoke tests (vitest)
npm run test:frontend # React component tests
npm run typecheck     # backend type-check
```

Built with a red → green TDD workflow. Backend timer/randomness are injected
(manual scheduler + deterministic outcomes) so the call lifecycle and winner
race are deterministic. The smoke test (`tests/static-serving.test.ts`) fails if
the backend can't serve the bundle, the SPA fallback, `/health`, or the API on
one origin.

---

## API

All endpoints are same-origin with the frontend.

| Method | Path | Description |
|--------|------|-------------|
| `GET`  | `/health` | Liveness check → `{ "status": "ok" }` |
| `GET`  | `/leads` | Seeded clinic leads |
| `POST` | `/sessions` | Create a `CREATED` session + ordered queue (`{ agentId, leadIds }`) |
| `POST` | `/sessions/:id/start` | Start a created session (idempotent; `409` if already stopped) |
| `GET`  | `/sessions/:id` | Session status, queue, calls, winner, metrics |
| `GET`  | `/leads/:id/crm-activities` | The app's own CRM activity for a lead |
| `GET`  | `/mock-crm/contacts` | Mock external CRM contacts |
| `GET`  | `/mock-crm/activities` | Mock external CRM activities |

---

## Project structure

```
src/                     Backend (TypeScript)
  app.ts                 Express app: routes, static serving, error handling
  index.ts               Startup: in-memory DB, seed, serve frontend bundle
  db/                    SQLite connection + schema + DatabaseConnection abstraction
  leads/                 Lead seed data + read queries
  sessions/             Session + queue persistence
  dialer/                Call lifecycle, 2-line concurrency, winner race
  crm/                   Mock CRM sync + idempotency
tests/                   Backend integration + smoke tests
frontend/                React + Vite + TypeScript
  src/screens/           Screen 1 (leads + session creation), Screen 2 (live dialer)
  src/api.ts             Same-origin API client
docs/spec/init-spec.md   Phased implementation plan
Dockerfile, fly.toml     Single-origin deploy artifacts
NOTES.md                 Tradeoffs, AI-tool usage, roadmap
```

---

## Deploy

The Node backend serves the built React bundle, so it's a single Fly.io app.

```bash
fly auth login
fly apps create asd-advanced-dialer
fly deploy --ha=false   # one machine: in-memory state is per-process
fly open
```

> **Keep the app at exactly one machine.** State is in-memory SQLite, so a
> second (HA) machine would hold a separate database and load-balanced requests
> would miss sessions created on the first. `--ha=false` prevents the second
> machine; `fly scale count 1 --yes` collapses a stray one. See `fly.toml` and
> `NOTES.md` for details.
