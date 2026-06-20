# Multi-Line Dialer + CRM — Advanced Track Implementation Plan

**Assessment:** AI Sales Doctor — Engineering Lead Take-Home (Advanced)
**Stack:** Node.js + TypeScript (Express or Fastify) · SQLite in-memory (`better-sqlite3`)
· React + Vite + TypeScript · Deployed on Fly.io

---

## Context

AI Sales Doctor validates SME clinic leads (Singapore) and sells the
validated data to buyers such as health insurers and medicine distributors.
This track simulates an agent's 2-line power dialer session over a batch of
leads, writing CRM activity records as calls resolve. No real telephony or
real CRM is used — both are explicitly mocked, with real integration
(Twilio, a real CRM) noted as future roadmap, not in scope tonight.

---

## Key Design Decisions

- **No real Twilio / no real CRM.** `providerCallId` is a mock string.
  Mock CRM lives inside the backend per spec ("Implement Mock CRM inside
  backend").
- **Call simulation:** random ring duration (~2–6s), then resolves via
  weighted random outcome — `CONNECTED` 30%, `NO_ANSWER` 35%, `VOICEMAIL`
  20%, `BUSY` 15%.
- **Winner tiebreak rule:** if both active calls resolve to `CONNECTED` at
  the same simulated tick, the first one processed by the event loop wins,
  deterministic by insertion order. No undefined behavior.
- **Session creation and execution are separate.** `POST /sessions`
  creates the persisted queue only; `POST /sessions/:id/start` transitions
  the session from `CREATED` to `RUNNING` and starts dialing. This keeps
  setup/audit state inspectable before any side effects occur.
- **Simulation is backend-driven**, not poll-driven: after a session is
  started, it advances via real server-side timers regardless of whether
  the frontend is polling. Polling only *observes* state; it never *drives*
  it. This avoids calls getting "stuck" if the UI stops polling
  mid-session.
- **Idempotency is enforced twice:** an app-level check (`calls.crm_synced`
  flag, read before attempting a CRM write) as the fast path, plus a
  DB-level `UNIQUE` constraint on `call_id` in both `crm_activities` and
  `mock_crm_activities` as a hard safety net.
- **TypeScript throughout** (backend and frontend) — chosen over plain JS
  so the call/session state machine can use proper enum/union types,
  making illegal states harder to represent by accident.
- **Storage:** SQLite in `:memory:` mode via `better-sqlite3` — real SQL,
  wiped on process restart. Fully normalized schema (see below); no
  JSON-in-TEXT columns.
- **DB abstraction:** application code must depend on a small data-access
  abstraction/repository boundary, not directly on `better-sqlite3`.
  Even though the current implementation uses an in-memory DB with a
  synchronous driver, do not let synchronous DB assumptions leak into
  services, routes, or tests. Treat DB operations as awaitable so the
  storage layer can later be swapped for an async driver or remote
  database without rewriting business logic.
- **Deployment:** single Fly.io app. Node backend serves the built React
  static files (same origin, simpler CORS, one deploy target).
  `auto_stop_machines = "off"` and `min_machines_running = 1` in
  `fly.toml`, so the in-memory state survives continuously through the
  review window rather than scaling to zero between requests.

---

## TDD Workflow

Each implementation phase follows red-green-refactor:

1. Write the smallest failing test that captures the next required
   behavior.
2. Implement only enough production code to make that test pass.
3. Refactor while keeping the test suite green.
4. Add a short manual/demo check only after the automated behavior is
   covered.

**Backend tests:** use fast unit/integration tests against isolated
in-memory SQLite databases. Timer-driven behavior should use fake timers
or injectable clock/randomness so tests are deterministic.

**Frontend tests:** use component tests for rendering, selection, polling
state, winner highlighting, and CRM sync indicators. Keep manual browser
checks for the final live experience rather than as the primary proof.

---

## Schema

```sql
CREATE TABLE leads (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  company TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  crm_external_id TEXT
);

CREATE TABLE dialer_sessions (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  winner_call_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('CREATED','RUNNING','STOPPED')),
  attempted INTEGER NOT NULL DEFAULT 0,
  connected INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  canceled INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE session_queue_leads (
  session_id TEXT NOT NULL REFERENCES dialer_sessions(id),
  lead_id TEXT NOT NULL REFERENCES leads(id),
  position INTEGER NOT NULL,
  dequeued_at TEXT,                  -- NULL = still waiting in queue
  PRIMARY KEY (session_id, lead_id)
);

CREATE TABLE calls (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id),
  session_id TEXT NOT NULL REFERENCES dialer_sessions(id),
  status TEXT NOT NULL CHECK(status IN ('RINGING','CONNECTED','NO_ANSWER','BUSY','VOICEMAIL','CANCELED_BY_DIALER')),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  provider_call_id TEXT NOT NULL,
  crm_synced INTEGER NOT NULL DEFAULT 0
);
-- "active calls" for a session = SELECT * FROM calls WHERE session_id = ? AND status = 'RINGING'
-- (derived from calls, not stored as a separate list, to avoid duplicated/driftable state)

CREATE TABLE crm_activities (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id),
  crm_external_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'CALL',
  call_id TEXT NOT NULL UNIQUE,
  disposition TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE mock_crm_contacts (
  crm_external_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  company TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT
);

CREATE TABLE mock_crm_activities (
  id TEXT PRIMARY KEY,
  crm_external_id TEXT NOT NULL,
  call_id TEXT NOT NULL UNIQUE,
  disposition TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL
);
```

**Why `session_queue_leads` has a `position` column:** SQL tables are
unordered sets — without an explicit sort key, there's no way to know which
lead should be dialed next. `position` (0, 1, 2...) encodes dial order;
`dequeued_at` (nullable) marks whether a lead has already been pulled into
a call, without deleting the row, preserving full session history for the
metrics/audit trail.

**Why `activeCallIds` isn't a stored column:** it's fully derivable from
`calls.status = 'RINGING'` for the session. Storing it separately would be
duplicated state that can drift out of sync with the real call records —
the same class of bug we avoided with `crm_synced` living directly on
`Call` rather than in a side `Set`/`Map`.

---

## Session Endpoint Contract

- `POST /sessions` — body includes `leadIds` in the requested dial order.
  Creates a `CREATED` session and its ordered queue. It must not create
  calls, start timers, or write CRM activity.
- `POST /sessions/:id/start` — starts a previously created session.
  For a `CREATED` session, atomically transition to `RUNNING`, start the
  backend-driven dialing lifecycle, and return the updated session state.
  Repeating start on an already `RUNNING` session is idempotent and returns
  the current state without creating duplicate calls/timers. Starting a
  `STOPPED` session returns a validation error such as HTTP `409 Conflict`.
- `GET /sessions/:id` — returns session status, queue state, calls,
  winner, and metrics. It observes the server-side state machine but does
  not advance it.

---

## Phase 1 — DB Layer + Schema

**Goal:** `better-sqlite3` wired up behind a DB abstraction, full schema
created on startup in `:memory:` mode. No seed data, no queries yet.

- Write a failing schema test that opens a fresh in-memory DB and asserts
  the required tables, foreign keys, `UNIQUE` constraints, and `CHECK`
  clauses exist
- Initialize SQLite in-memory connection
- Run schema creation (all 7 tables above) on startup
- Expose database access through async repository/data-access functions,
  even when their implementation delegates to synchronous `better-sqlite3`
  calls internally
- Keep a tiny startup sanity log/check if useful, but treat the schema
  test as the source of truth

**Review checkpoint:** Schema test is green; inspect the schema file
directly for readability and confirm it matches the design above,
including the `CREATED` session status.

---

## Phase 2 — Seed Data + Read Queries

**Goal:** Pure data-access functions, no dialer logic yet.

- Write failing data-access tests for seeded lead count/shape,
  `getLeadById(id)`, and `getAllLeads()`
- Seed 4–8 fake SME clinic leads into `leads`
- `getLeadById(id)`, `getAllLeads()` — read-only functions
- No writes beyond seeding, no session/call logic

**Review checkpoint:** Data-access tests are green; optionally verify one
manual call or log output for developer ergonomics.

---

## Phase 3 — Session + Queue Creation (no execution yet)

**Goal:** Prove a session and its ordered queue can be correctly persisted,
with no calls or timers involved yet.

- Write failing API/integration tests for `POST /sessions` and
  `GET /sessions/:id`, including ordered queue persistence and no call rows
  being created
- `POST /sessions` — given a list of `leadIds`, creates a
  `dialer_sessions` row and corresponding `session_queue_leads` rows with
  correct `position` values; session `status` starts `CREATED`
- `GET /sessions/:id` — returns session + queue state (all leads still
  `dequeued_at: null` at this point)
- **No timers. No calls created.** This phase only proves persistence and
  ordering are correct.

**Review checkpoint:** Session API tests are green; then create one
session via curl/Postman with a known list of lead IDs to confirm the
response is easy to inspect.

---

## Phase 4 — Single Call Lifecycle (no concurrency yet)

**Goal:** Prove the timer-driven call lifecycle works correctly in
isolation, before concurrency is introduced.

- Write failing API/integration tests for `POST /sessions/:id/start`:
  starting a `CREATED` session transitions it to `RUNNING`, starts the
  lifecycle, and returns the updated session state
- Starting an already `RUNNING` session is idempotent and must not create
  duplicate calls or timers; starting a `STOPPED` session returns a
  validation error such as HTTP `409 Conflict`
- Write failing lifecycle tests with deterministic fake timers/randomness:
  after `POST /sessions/:id/start`, one queued lead becomes one `RINGING`
  call, then resolves to the expected terminal status after the simulated
  delay
- Logic to pull **one** lead off the queue, create **one** `RINGING` call
  only when the session is started
- After a randomized delay (~2–6s), resolve it to a terminal status via
  the weighted-random distribution
- Deliberately ignore the 2-line concurrency and winner logic for now —
  only one call exists at a time in this phase

**Review checkpoint:** Lifecycle tests are green; then start a session and
poll `GET /sessions/:id` repeatedly to watch exactly one call transition
`RINGING` -> terminal after a few seconds. Also verify that creating a
session without starting it creates no calls.

---

## Phase 5 — Two-Line Concurrency + Slot Refill

**Goal:** Extend Phase 4 so up to 2 calls run concurrently, with automatic
slot refill from the queue.

- Write failing deterministic tests for max-two active calls, slot refill
  after any terminal outcome, queue order preservation, and session
  completion once queue and active calls are empty
- Up to **2** active (`RINGING`) calls at once per session
- When any call goes terminal (any outcome), immediately pull the next
  queued lead (if any) into the freed slot
- Session completion check: queue empty AND no active calls remaining →
  session `status` flips to `STOPPED`
- **Still no winner logic** — if both calls happen to connect, nothing
  special happens yet (that's Phase 6)

**Review checkpoint:** Concurrency/refill tests are green; then watch one
full session to confirm two lines fill, drain, refill, and stop as expected.

---

## Phase 6 — Winner Detection + Forced Cancellation

**Goal:** Implement the race-condition logic — the trickiest correctness
piece in the whole system.

- Write failing race-condition tests for first `CONNECTED` winning,
  forced cancellation of the other active ringing call, deterministic
  simultaneous-resolution tiebreak, no-winner sessions, and metrics
  counters across all outcome types
- First call to resolve `CONNECTED` (while the other line is still
  `RINGING`) sets `dialer_sessions.winner_call_id`, and immediately
  force-resolves the other active call to `CANCELED_BY_DIALER`
- Simultaneous-resolution tiebreak: deterministic by insertion order
  (first processed by the event loop wins)
- Metrics counters (`attempted`, `connected`, `failed`, `canceled`)
  updated correctly across all outcome types

**Review checkpoint:** Winner/metrics tests are green; then run several
sessions and watch for winner cancellation, no-winner drain, and correct
metrics in the live response.

---

## Phase 7 — Mock CRM + Idempotency

**Goal:** Implement the CRM sync side-effect with double-enforced
idempotency.

- Write failing CRM tests for contact upsert/backfill, app activity write,
  mock CRM activity write, `crm_synced` flipping to `1`, repeated sync
  attempts producing no duplicates, and `UNIQUE(call_id)` rejecting
  duplicates as the hard safety net
- `GET /mock-crm/contacts`, `GET /mock-crm/activities`
- On every terminal call: if `lead.crm_external_id` is null, upsert the
  contact into `mock_crm_contacts` (and backfill `crm_external_id` onto
  the lead); then write a `crm_activities` row (app's own record) **and**
  a `mock_crm_activities` row (external system's record)
- Flip `calls.crm_synced` to `1` after a successful write
- Idempotency: check `crm_synced` before attempting a write (app-level
  fast path) + rely on the `UNIQUE(call_id)` constraint as a hard
  safety net
- `GET /leads/:id/crm-activities` — app's own view

**Review checkpoint:** CRM/idempotency tests are green; then run a full
session via curl/Postman and inspect both `/mock-crm/contacts` and
`/mock-crm/activities`.

---

## Phase 8 — Frontend Screen 1 (Leads + Session Creation)

**Goal:** Setup screen — select leads, create and start a session.

- Write failing component tests for lead loading, checkbox selection,
  disabled/enabled create/start states, successful `POST /sessions`,
  successful `POST /sessions/:id/start`, and navigation to Screen 2
- Fetch + display seeded leads list (4–8 leads) with checkboxes
- "Create Dialer Session" button → `POST /sessions` with selected lead IDs;
  response has `status: "CREATED"` and no calls
- "Start" button → `POST /sessions/:id/start`
- Navigate to Screen 2 once started

**Review checkpoint:** Screen 1 component tests are green; then do a quick
browser check against the spec's Screen 1 requirements.

---

## Phase 9 — Frontend Screen 2 (Live Dialer View)

**Goal:** The live, polling-driven session view.

- Write failing component tests for polling state updates, two active call
  cards, winner highlighting, metrics rendering, and per-call CRM sync
  status
- Poll `GET /sessions/:id` every 1–2 seconds
- Two call cards (one per active line): lead name, phone, status
- Highlight the winner call when `winner_call_id` is set
- Session metrics panel (attempted/connected/failed/canceled)
- Per-call/lead CRM sync status, read directly from `crm_synced` on the
  polled call data

**Review checkpoint:** Screen 2 component tests are green; then run the
full live demo experience, start a session, and confirm all required UI
elements update correctly via polling.

---

## Phase 10 — Deploy + NOTES.md

**Goal:** Submission-ready deliverable.

- Add/keep a build or smoke test that fails if the frontend cannot build,
  backend cannot serve the static bundle, or the health/session endpoints
  are unavailable after startup
- Build the React app; serve the static build from the Node backend
  (single origin)
- `fly.toml`: `auto_stop_machines = "off"`, `min_machines_running = 1`
- Deploy to Fly.io, smoke-test the live URL end-to-end
- Write `NOTES.md`:
  - Tradeoffs: denormalization decisions, in-memory state caveat
    ("deployed as a single Fly.io machine with in-memory state; in
    production this would need persistent storage and the app would no
    longer assume a single long-lived process"), deployment cost note
    ("pay-as-you-go Fly.io account; usage stayed within the platform's
    free billing threshold")
  - AI tool usage: what was used, what was verified
  - Roadmap: real Twilio integration, real CRM integration, two-source
    enrichment design from the Basic track (MOH/HealthHub-style licence
    verification + commercial contact enrichment), SQLite-backed richer
    querying for Basic if not already applied there

---
