# NOTES — Multi-Line Dialer + CRM (Advanced Track)

A simulated 2-line power dialer over a batch of SME clinic leads, writing CRM
activity records as calls resolve. No real telephony and no real CRM — both are
mocked, with real integration noted as roadmap below.

**Stack:** Node + TypeScript (Express 5) · `better-sqlite3` in `:memory:` mode ·
React + Vite + TypeScript · deployed as a single Fly.io app.

---

## Running locally

```bash
# Backend (API + serves built bundle if present) on :3000
npm install
npm run dev

# Frontend dev server on :5173, proxies API calls to :3000
cd frontend && npm install && npm run dev
```

Production-style single origin (one port serves API + UI):

```bash
npm run build:all     # builds frontend/dist then dist/ (backend)
npm start             # node dist/index.js, serves both on :3000
```

## Tests

```bash
npm test              # backend unit/integration + smoke (vitest)
npm run test:frontend # React component tests (vitest + Testing Library)
```

- **Backend:** isolated in-memory SQLite per test; timer/randomness are injected
  (manual scheduler + deterministic outcomes) so call-lifecycle and race tests
  are deterministic.
- **Frontend:** component tests for lead loading/selection, session create/start
  + navigation, polling updates, two active line cards, winner highlight,
  metrics, and per-call CRM sync status.
- **Smoke (`tests/static-serving.test.ts`):** fails if the backend can't serve
  the static bundle, the SPA fallback, `/health`, or the API on one origin.
  Combined with `npm run build:all` (which fails the deploy if either build
  breaks), this guards the Phase 10 deliverable.

---

## Tradeoffs & design decisions

### Storage is in-memory SQLite (the biggest caveat)
State lives in `better-sqlite3`'s `:memory:` database and is **wiped on process
restart**. The app is deployed as a **single Fly.io machine** with
`auto_stop_machines = "off"` and `min_machines_running = 1` so that in-memory
state survives continuously through the review window rather than scaling to
zero between requests. In production this would need persistent storage
(Postgres / LiteFS / managed SQLite), and the app would no longer be able to
assume a single long-lived process — sessions, timers, and the winner race would
have to coordinate across instances (see roadmap).

All DB access goes through a small async repository/data-access boundary
(`DatabaseConnection`) rather than calling `better-sqlite3` directly. The driver
is synchronous today, but services/routes/tests treat DB ops as awaitable, so
the storage layer can be swapped for an async/remote driver without rewriting
business logic.

### Schema is normalized, not denormalized
No JSON-in-TEXT columns; 7 fully normalized tables. Two deliberate "shape"
choices worth calling out:
- **`session_queue_leads.position`** encodes dial order (SQL sets are
  unordered), and **`dequeued_at`** marks a lead as pulled into a call without
  deleting the row, preserving the full session history / audit trail.
- **`activeCallIds` is *not* stored** — "active calls" is derived from
  `calls.status = 'RINGING'`. Storing it separately would be duplicated state
  that can drift; the same reason `crm_synced` lives on the `Call` row rather
  than in a side set.

### Two CRM tables on purpose
`crm_activities` (the app's own record) and `mock_crm_activities` (the external
system's record) are written separately to model the boundary between "our CRM
view" and "the third-party CRM". The mock CRM lives inside the backend per spec.

### Idempotency is enforced twice
An app-level fast path (`calls.crm_synced` is checked before any CRM write) plus
a hard DB safety net (`UNIQUE(call_id)` on both activity tables). A repeated
sync attempt is a no-op; a duplicate insert is rejected by the constraint.

### Winner race is deterministic
First call to resolve `CONNECTED` claims `winner_call_id` via a guarded
`UPDATE ... WHERE status='RUNNING' AND winner_call_id IS NULL` (atomic), then
force-resolves the other active line to `CANCELED_BY_DIALER`. Simultaneous
resolution is broken deterministically by event-loop processing order. CRM
activity reads tiebreak on the row's insertion order (`rowid`), not the random
activity `id`, so the winner's activity always precedes the cancellation when
their timestamps tie.

### Session creation vs. execution are separate endpoints
`POST /sessions` only persists the `CREATED` queue (no calls/timers/CRM writes);
`POST /sessions/:id/start` transitions `CREATED → RUNNING` and starts the
backend-driven lifecycle. This keeps setup/audit state inspectable before any
side effects, and makes start idempotent / safe to retry.

### Simulation is backend-driven, polling only observes
After start, calls advance via real server-side timers regardless of whether the
UI is polling — calls never get "stuck" if the browser stops polling. Screen 2
polls `GET /sessions/:id` every 1.5s purely to observe, and stops polling once
the session is `STOPPED`.

### Frontend uses HashRouter
The documented API contract includes `GET /sessions/:id` returning session JSON.
A browser refresh on a `BrowserRouter` path like `/sessions/:id` would collide
with that route. `HashRouter` keeps client-side routes in the URL fragment
(`/#/sessions/:id`), so the server only ever sees `/` for navigation and the API
contract stays exactly as specified — at the cosmetic cost of a `#` in the URL,
acceptable for this in-memory demo.

### Deployment cost
Deployed on a pay-as-you-go Fly.io account; a single `shared-cpu-1x` / 256MB
machine kept always-on stayed within the platform's free billing threshold.

---

## Deploying to Fly.io

The Node backend serves the built React bundle (single origin, simpler CORS, one
deploy target). Artifacts: multi-stage `Dockerfile` (builds frontend, then
backend incl. native `better-sqlite3`, then a slim runtime) and `fly.toml`
(`internal_port = 3000`, `auto_stop_machines = "off"`,
`min_machines_running = 1`, `/health` check).

```bash
fly auth login
fly apps create asd-advanced-dialer    # or `fly launch --copy-config --no-deploy`
fly deploy --ha=false                  # --ha=false: keep ONE machine (in-memory state)
fly open                               # smoke-test the live URL
```

> `--ha=false` matters: `fly deploy` otherwise provisions a second machine for
> high availability, and because state is per-process in-memory SQLite, requests
> load-balanced to the second machine would not see sessions created on the
> first. If a stray machine ever appears, collapse to one with
> `fly scale count 1 --yes`.

> Not deployed from this environment — `fly deploy` needs your Fly.io
> credentials and provisions billable resources, so the artifacts are prepared
> and the command is left for you to run. The full create → start → poll → CRM
> flow was verified locally against the built single-origin server.

---

## AI tool usage

- **Tool:** Claude Code (Anthropic) was used as a pair-programmer to scaffold the
  TDD phases, write tests, and implement backend/frontend code.
- **Workflow:** every phase followed red → green — a failing test was written and
  run first, then the minimum code to pass it, verified by re-running the suite.
- **What was verified by hand (not just trusted):**
  - Full backend + frontend test suites run green locally.
  - A real `npm run build:all` produces both bundles; the built backend boots and
    serves `index.html`, hashed assets, `/health`, the SPA fallback, and the JSON
    API on one origin (curl-checked).
  - A live end-to-end session (create → start → drain) produced the expected
    `RINGING → terminal` transitions, a deterministic winner with forced
    cancellation, correct `attempted/connected/failed/canceled` metrics, and
    matching `mock-crm/activities`.
  - A pre-existing flaky CRM ordering test was reproduced, root-caused (random
    UUID tiebreak), fixed with an insertion-order (`rowid`) tiebreak, and
    confirmed stable across repeated runs.

---

## Roadmap (not in scope tonight)

- **Real Twilio integration:** replace the mock call simulation and
  `provider_call_id` with Twilio Programmable Voice — outbound calls, status
  callbacks (ringing/answered/busy/no-answer), and AMD for voicemail detection.
  The dialer state machine already models the outcomes these webhooks provide.
- **Real CRM integration:** swap the in-backend mock CRM for a real CRM
  (HubSpot / Salesforce) behind the existing repository boundary — contact
  upsert + activity logging — keeping the double-write idempotency semantics.
- **Two-source enrichment (from the Basic track):** validate clinic leads by
  combining an official licence-verification source (MOH / HealthHub-style
  registry) with commercial contact enrichment, reconciling the two into the
  `leads` / `mock_crm_contacts` records before they enter a dial queue.
- **Richer SQLite-backed querying for the Basic track** if not already applied
  there (filtering/segmentation of validated leads).
- **Multi-instance correctness:** with persistent storage, move timer
  scheduling and the winner race to a coordinator (DB advisory locks or a job
  queue) so the 2-line concurrency and forced-cancellation guarantees hold
  across more than one process.
