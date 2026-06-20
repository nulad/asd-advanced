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
- **Simulation is backend-driven**, not poll-driven: the session advances
  via real server-side timers regardless of whether the frontend is
  polling. Polling only *observes* state; it never *drives* it. This
  avoids calls getting "stuck" if the UI stops polling mid-session.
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
- **Deployment:** single Fly.io app. Node backend serves the built React
  static files (same origin, simpler CORS, one deploy target).
  `auto_stop_machines = "off"` and `min_machines_running = 1` in
  `fly.toml`, so the in-memory state survives continuously through the
  review window rather than scaling to zero between requests.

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
  status TEXT NOT NULL CHECK(status IN ('RUNNING','STOPPED')),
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

## Phase 1 — DB Layer + Schema

**Goal:** `better-sqlite3` wired up, full schema created on startup in
`:memory:` mode. No seed data, no queries yet.

- Initialize SQLite in-memory connection
- Run schema creation (all 7 tables above) on startup
- Sanity check: confirm tables exist (e.g. `sqlite_master` query or a small
  startup log)

**Review checkpoint:** Inspect the schema file directly; confirm
constraints, foreign keys, and `CHECK` clauses match the design above.

---

## Phase 2 — Seed Data + Read Queries

**Goal:** Pure data-access functions, no dialer logic yet.

- Seed 4–8 fake SME clinic leads into `leads`
- `getLeadById(id)`, `getAllLeads()` — read-only functions
- No writes beyond seeding, no session/call logic

**Review checkpoint:** Small, pure functions — easy to verify correctness
by inspection and a couple of manual calls.

---

## Phase 3 — Session + Queue Creation (no execution yet)

**Goal:** Prove a session and its ordered queue can be correctly persisted,
with no calls or timers involved yet.

- `POST /sessions` — given a list of `leadIds`, creates a
  `dialer_sessions` row and corresponding `session_queue_leads` rows with
  correct `position` values; session `status` starts `RUNNING`
- `GET /sessions/:id` — returns session + queue state (all leads still
  `dequeued_at: null` at this point)
- **No timers. No calls created.** This phase only proves persistence and
  ordering are correct.

**Review checkpoint:** Create a session via curl/Postman with a known list
of lead IDs; confirm queue rows have the correct `position` order and
nothing else has happened.

---

## Phase 4 — Single Call Lifecycle (no concurrency yet)

**Goal:** Prove the timer-driven call lifecycle works correctly in
isolation, before concurrency is introduced.

- Logic to pull **one** lead off the queue, create **one** `RINGING` call
- After a randomized delay (~2–6s), resolve it to a terminal status via
  the weighted-random distribution
- Deliberately ignore the 2-line concurrency and winner logic for now —
  only one call exists at a time in this phase

**Review checkpoint:** Start a session, poll `GET /sessions/:id`
repeatedly, watch exactly one call transition `RINGING` → terminal after a
few seconds. Confirms the timer mechanism itself before complicating it.

---

## Phase 5 — Two-Line Concurrency + Slot Refill

**Goal:** Extend Phase 4 so up to 2 calls run concurrently, with automatic
slot refill from the queue.

- Up to **2** active (`RINGING`) calls at once per session
- When any call goes terminal (any outcome), immediately pull the next
  queued lead (if any) into the freed slot
- Session completion check: queue empty AND no active calls remaining →
  session `status` flips to `STOPPED`
- **Still no winner logic** — if both calls happen to connect, nothing
  special happens yet (that's Phase 6)

**Review checkpoint:** Watch two lines fill, drain, and refill correctly
across a full session; confirm queue order is respected and the session
correctly stops once exhausted.

---

## Phase 6 — Winner Detection + Forced Cancellation

**Goal:** Implement the race-condition logic — the trickiest correctness
piece in the whole system.

- First call to resolve `CONNECTED` (while the other line is still
  `RINGING`) sets `dialer_sessions.winner_call_id`, and immediately
  force-resolves the other active call to `CANCELED_BY_DIALER`
- Simultaneous-resolution tiebreak: deterministic by insertion order
  (first processed by the event loop wins)
- Metrics counters (`attempted`, `connected`, `failed`, `canceled`)
  updated correctly across all outcome types

**Review checkpoint:** Run several sessions and watch for: (a) winner +
forced cancellation triggering correctly, (b) the case where no call ever
connects (queue just drains normally, no winner), (c) metrics tallying
correctly in both cases.

---

## Phase 7 — Mock CRM + Idempotency

**Goal:** Implement the CRM sync side-effect with double-enforced
idempotency.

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

**Review checkpoint:** Run a full session via curl/Postman, then inspect
both `/mock-crm/contacts` and `/mock-crm/activities`. Confirm exactly one
activity per terminal call, with no duplicates even under repeated
triggers.

---

## Phase 8 — Frontend Screen 1 (Leads + Session Creation)

**Goal:** Setup screen — select leads, create and start a session.

- Fetch + display seeded leads list (4–8 leads) with checkboxes
- "Create Dialer Session" button → `POST /sessions` with selected lead IDs
- "Start" button → triggers session start
- Navigate to Screen 2 once started

**Review checkpoint:** UI-only review — straightforward to eyeball
against the spec's Screen 1 requirements.

---

## Phase 9 — Frontend Screen 2 (Live Dialer View)

**Goal:** The live, polling-driven session view.

- Poll `GET /sessions/:id` every 1–2 seconds
- Two call cards (one per active line): lead name, phone, status
- Highlight the winner call when `winner_call_id` is set
- Session metrics panel (attempted/connected/failed/canceled)
- Per-call/lead CRM sync status, read directly from `crm_synced` on the
  polled call data

**Review checkpoint:** Full live demo experience — start a session, watch
it play out in real time, confirm all required UI elements update
correctly via polling.

---

## Phase 10 — Deploy + NOTES.md

**Goal:** Submission-ready deliverable.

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