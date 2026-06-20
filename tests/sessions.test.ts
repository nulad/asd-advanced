import inject from "light-my-request";
import type { Express } from "express";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createSeededInMemoryDatabase } from "../src/db/sqlite.js";
import type { TimerScheduler } from "../src/dialer/service.js";
import type { TerminalCallStatus } from "../src/sessions/repository.js";

describe("sessions API", () => {
  it("creates a created session with an ordered queue and no calls", async () => {
    const db = await createSeededInMemoryDatabase();
    const app = createApp(db);

    try {
      const response = await requestApp(app, {
        method: "POST",
        url: "/sessions",
        body: {
          agentId: "agent-001",
          leadIds: ["lead-003", "lead-001", "lead-004"]
        }
      });

      expect(response.status).toBe(201);
      expect(response.body).toEqual({
        id: expect.any(String),
        agentId: "agent-001",
        winnerCallId: null,
        status: "CREATED",
        attempted: 0,
        connected: 0,
        failed: 0,
        canceled: 0,
        queue: [
          { leadId: "lead-003", position: 0, dequeuedAt: null },
          { leadId: "lead-001", position: 1, dequeuedAt: null },
          { leadId: "lead-004", position: 2, dequeuedAt: null }
        ],
        calls: []
      });

      await expect(
        db.all<{ id: string }>("SELECT id FROM calls WHERE session_id = ?", [response.body.id])
      ).resolves.toEqual([]);
    } finally {
      await db.close();
    }
  });

  it("returns a created session with the persisted queue order", async () => {
    const db = await createSeededInMemoryDatabase();
    const app = createApp(db);

    try {
      const created = await requestApp(app, {
        method: "POST",
        url: "/sessions",
        body: {
          agentId: "agent-002",
          leadIds: ["lead-006", "lead-002"]
        }
      });
      expect(created.status).toBe(201);

      const fetched = await requestApp(app, {
        method: "GET",
        url: `/sessions/${created.body.id}`
      });

      expect(fetched.status).toBe(200);
      expect(fetched.body).toEqual(created.body);
      expect(fetched.body.queue).toEqual([
        { leadId: "lead-006", position: 0, dequeuedAt: null },
        { leadId: "lead-002", position: 1, dequeuedAt: null }
      ]);
      await expect(
        db.all<{ id: string }>("SELECT id FROM calls WHERE session_id = ?", [created.body.id])
      ).resolves.toEqual([]);
    } finally {
      await db.close();
    }
  });

  it("returns 404 for a missing session", async () => {
    const db = await createSeededInMemoryDatabase();
    const app = createApp(db);

    try {
      const response = await requestApp(app, {
        method: "GET",
        url: "/sessions/does-not-exist"
      });

      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "Session not found" });
    } finally {
      await db.close();
    }
  });

  it("starts a created session, creates one ringing call, and resolves it by timer", async () => {
    const db = await createSeededInMemoryDatabase();
    const scheduler = createManualScheduler();
    const app = createApp(db, {
      dialer: {
        simulation: {
          nextRingDelayMs: () => 3000,
          nextOutcome: () => "NO_ANSWER"
        },
        scheduler
      }
    });

    try {
      const created = await requestApp(app, {
        method: "POST",
        url: "/sessions",
        body: {
          agentId: "agent-003",
          leadIds: ["lead-001"]
        }
      });

      const started = await requestApp(app, {
        method: "POST",
        url: `/sessions/${created.body.id}/start`
      });

      expect(started.status).toBe(200);
      expect(started.body).toMatchObject({
        id: created.body.id,
        status: "RUNNING",
        attempted: 1,
        connected: 0,
        failed: 0,
        canceled: 0,
        queue: [{ leadId: "lead-001", position: 0, dequeuedAt: expect.any(String) }],
        calls: [
          {
            id: expect.any(String),
            leadId: "lead-001",
            sessionId: created.body.id,
            status: "RINGING",
            startedAt: expect.any(String),
            endedAt: null,
            providerCallId: expect.stringMatching(/^mock-call-/),
            crmSynced: false
          }
        ]
      });
      expect(scheduler.scheduled).toHaveLength(1);
      expect(scheduler.scheduled[0]?.delayMs).toBe(3000);

      const stillRinging = await requestApp(app, {
        method: "GET",
        url: `/sessions/${created.body.id}`
      });

      expect(stillRinging.body.status).toBe("RUNNING");
      expect(stillRinging.body.calls).toHaveLength(1);
      expect(stillRinging.body.calls[0]).toMatchObject({ status: "RINGING", endedAt: null });

      await scheduler.runNext();
      const resolved = await requestApp(app, {
        method: "GET",
        url: `/sessions/${created.body.id}`
      });

      expect(resolved.body).toMatchObject({
        status: "STOPPED",
        attempted: 1,
        connected: 0,
        failed: 1,
        canceled: 0,
        calls: [
          {
            leadId: "lead-001",
            status: "NO_ANSWER",
            endedAt: expect.any(String)
          }
        ]
      });
    } finally {
      await db.close();
    }
  });

  it("runs two active calls, refills freed slots, preserves queue order, and stops on drain", async () => {
    const db = await createSeededInMemoryDatabase();
    const scheduler = createManualScheduler();
    const nextOutcome = queuedOutcomes(["BUSY", "NO_ANSWER", "VOICEMAIL", "CONNECTED"]);
    const app = createApp(db, {
      dialer: {
        simulation: {
          nextRingDelayMs: () => 3000,
          nextOutcome
        },
        scheduler
      }
    });

    try {
      const created = await requestApp(app, {
        method: "POST",
        url: "/sessions",
        body: {
          agentId: "agent-004",
          leadIds: ["lead-001", "lead-002", "lead-003", "lead-004"]
        }
      });

      const started = await requestApp(app, {
        method: "POST",
        url: `/sessions/${created.body.id}/start`
      });

      expect(started.status).toBe(200);
      expect(started.body.status).toBe("RUNNING");
      expect(started.body.attempted).toBe(2);
      expect(activeCalls(started.body)).toHaveLength(2);
      expect(started.body.calls.map((call: { leadId: string }) => call.leadId)).toEqual([
        "lead-001",
        "lead-002"
      ]);
      expect(scheduler.scheduled).toHaveLength(2);

      await scheduler.runNext();
      const firstRefill = await requestApp(app, {
        method: "GET",
        url: `/sessions/${created.body.id}`
      });

      expect(firstRefill.body).toMatchObject({
        status: "RUNNING",
        attempted: 3,
        connected: 0,
        failed: 1,
        canceled: 0
      });
      expect(firstRefill.body.calls.map((call: { leadId: string }) => call.leadId)).toEqual([
        "lead-001",
        "lead-002",
        "lead-003"
      ]);
      expect(firstRefill.body.calls[0]).toMatchObject({
        leadId: "lead-001",
        status: "BUSY",
        endedAt: expect.any(String)
      });
      expect(activeCalls(firstRefill.body).map((call: { leadId: string }) => call.leadId)).toEqual([
        "lead-002",
        "lead-003"
      ]);
      expect(scheduler.scheduled).toHaveLength(2);

      await scheduler.runNext();
      const secondRefill = await requestApp(app, {
        method: "GET",
        url: `/sessions/${created.body.id}`
      });

      expect(secondRefill.body).toMatchObject({
        status: "RUNNING",
        attempted: 4,
        connected: 0,
        failed: 2,
        canceled: 0
      });
      expect(activeCalls(secondRefill.body).map((call: { leadId: string }) => call.leadId)).toEqual([
        "lead-003",
        "lead-004"
      ]);
      expect(scheduler.scheduled).toHaveLength(2);

      await scheduler.runNext();
      const oneRemaining = await requestApp(app, {
        method: "GET",
        url: `/sessions/${created.body.id}`
      });

      expect(oneRemaining.body.status).toBe("RUNNING");
      expect(oneRemaining.body.attempted).toBe(4);
      expect(oneRemaining.body.failed).toBe(3);
      expect(activeCalls(oneRemaining.body).map((call: { leadId: string }) => call.leadId)).toEqual([
        "lead-004"
      ]);
      expect(scheduler.scheduled).toHaveLength(1);

      await scheduler.runNext();
      const drained = await requestApp(app, {
        method: "GET",
        url: `/sessions/${created.body.id}`
      });

      expect(drained.body).toMatchObject({
        status: "STOPPED",
        attempted: 4,
        connected: 1,
        failed: 3,
        canceled: 0
      });
      expect(activeCalls(drained.body)).toEqual([]);
      expect(drained.body.calls.map((call: { leadId: string; status: string }) => ({
        leadId: call.leadId,
        status: call.status
      }))).toEqual([
        { leadId: "lead-001", status: "BUSY" },
        { leadId: "lead-002", status: "NO_ANSWER" },
        { leadId: "lead-003", status: "VOICEMAIL" },
        { leadId: "lead-004", status: "CONNECTED" }
      ]);
      expect(scheduler.scheduled).toHaveLength(0);
    } finally {
      await db.close();
    }
  });

  it("records the first connected call as winner, cancels the other active call, and does not refill", async () => {
    const db = await createSeededInMemoryDatabase();
    const scheduler = createManualScheduler();
    const nextOutcome = queuedOutcomes(["CONNECTED", "CONNECTED"]);
    const app = createApp(db, {
      dialer: {
        simulation: {
          nextRingDelayMs: () => 3000,
          nextOutcome
        },
        scheduler
      }
    });

    try {
      const created = await requestApp(app, {
        method: "POST",
        url: "/sessions",
        body: {
          agentId: "agent-005",
          leadIds: ["lead-001", "lead-002", "lead-003"]
        }
      });

      const started = await requestApp(app, {
        method: "POST",
        url: `/sessions/${created.body.id}/start`
      });
      const winningCallId = started.body.calls[0].id;

      expect(activeCalls(started.body)).toHaveLength(2);
      expect(scheduler.scheduled).toHaveLength(2);

      await scheduler.runNext();
      const afterWinner = await requestApp(app, {
        method: "GET",
        url: `/sessions/${created.body.id}`
      });

      expect(afterWinner.body).toMatchObject({
        status: "STOPPED",
        winnerCallId: winningCallId,
        attempted: 2,
        connected: 1,
        failed: 0,
        canceled: 1
      });
      expect(activeCalls(afterWinner.body)).toEqual([]);
      expect(afterWinner.body.calls.map((call: { leadId: string; status: string }) => ({
        leadId: call.leadId,
        status: call.status
      }))).toEqual([
        { leadId: "lead-001", status: "CONNECTED" },
        { leadId: "lead-002", status: "CANCELED_BY_DIALER" }
      ]);
      expect(afterWinner.body.calls).toEqual([
        expect.objectContaining({ leadId: "lead-001", endedAt: expect.any(String) }),
        expect.objectContaining({ leadId: "lead-002", endedAt: expect.any(String) })
      ]);
      expect(afterWinner.body.queue).toEqual([
        { leadId: "lead-001", position: 0, dequeuedAt: expect.any(String) },
        { leadId: "lead-002", position: 1, dequeuedAt: expect.any(String) },
        { leadId: "lead-003", position: 2, dequeuedAt: null }
      ]);
      expect(scheduler.scheduled).toHaveLength(1);

      await scheduler.runNext();
      const afterCanceledTimer = await requestApp(app, {
        method: "GET",
        url: `/sessions/${created.body.id}`
      });

      expect(afterCanceledTimer.body).toMatchObject({
        status: "STOPPED",
        winnerCallId: winningCallId,
        attempted: 2,
        connected: 1,
        failed: 0,
        canceled: 1
      });
      expect(afterCanceledTimer.body.calls).toHaveLength(2);
    } finally {
      await db.close();
    }
  });

  it("preserves no-winner sessions when every call fails", async () => {
    const db = await createSeededInMemoryDatabase();
    const scheduler = createManualScheduler();
    const nextOutcome = queuedOutcomes(["BUSY", "NO_ANSWER"]);
    const app = createApp(db, {
      dialer: {
        simulation: {
          nextRingDelayMs: () => 3000,
          nextOutcome
        },
        scheduler
      }
    });

    try {
      const created = await requestApp(app, {
        method: "POST",
        url: "/sessions",
        body: {
          agentId: "agent-006",
          leadIds: ["lead-001", "lead-002"]
        }
      });

      await requestApp(app, {
        method: "POST",
        url: `/sessions/${created.body.id}/start`
      });
      await scheduler.runNext();
      await scheduler.runNext();

      const drained = await requestApp(app, {
        method: "GET",
        url: `/sessions/${created.body.id}`
      });

      expect(drained.body).toMatchObject({
        status: "STOPPED",
        winnerCallId: null,
        attempted: 2,
        connected: 0,
        failed: 2,
        canceled: 0
      });
      expect(drained.body.calls.map((call: { status: string }) => call.status)).toEqual([
        "BUSY",
        "NO_ANSWER"
      ]);
    } finally {
      await db.close();
    }
  });

  it("treats starting an already running session as idempotent", async () => {
    const db = await createSeededInMemoryDatabase();
    const scheduler = createManualScheduler();
    const app = createApp(db, {
      dialer: {
        simulation: {
          nextRingDelayMs: () => 3000,
          nextOutcome: () => "BUSY"
        },
        scheduler
      }
    });

    try {
      const created = await requestApp(app, {
        method: "POST",
        url: "/sessions",
        body: {
          agentId: "agent-007",
          leadIds: ["lead-002"]
        }
      });

      await requestApp(app, {
        method: "POST",
        url: `/sessions/${created.body.id}/start`
      });
      const repeated = await requestApp(app, {
        method: "POST",
        url: `/sessions/${created.body.id}/start`
      });

      expect(repeated.status).toBe(200);
      expect(repeated.body.status).toBe("RUNNING");
      expect(repeated.body.calls).toHaveLength(1);
      expect(scheduler.scheduled).toHaveLength(1);
      await expect(
        db.all<{ id: string }>("SELECT id FROM calls WHERE session_id = ?", [created.body.id])
      ).resolves.toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  it("rejects starting a stopped session", async () => {
    const db = await createSeededInMemoryDatabase();
    const scheduler = createManualScheduler();
    const app = createApp(db, {
      dialer: {
        simulation: {
          nextRingDelayMs: () => 1,
          nextOutcome: () => "CONNECTED"
        },
        scheduler
      }
    });

    try {
      const created = await requestApp(app, {
        method: "POST",
        url: "/sessions",
        body: {
          agentId: "agent-008",
          leadIds: ["lead-003"]
        }
      });

      await requestApp(app, {
        method: "POST",
        url: `/sessions/${created.body.id}/start`
      });
      await scheduler.runNext();

      const rejected = await requestApp(app, {
        method: "POST",
        url: `/sessions/${created.body.id}/start`
      });

      expect(rejected.status).toBe(409);
      expect(rejected.body).toEqual({
        error: `Session is already stopped: ${created.body.id}`,
        sessionId: created.body.id
      });
    } finally {
      await db.close();
    }
  });

  it("returns 404 when starting a missing session", async () => {
    const db = await createSeededInMemoryDatabase();
    const app = createApp(db);

    try {
      const response = await requestApp(app, {
        method: "POST",
        url: "/sessions/does-not-exist/start"
      });

      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "Session not found" });
    } finally {
      await db.close();
    }
  });

  it("rejects unknown leads without creating a session", async () => {
    const db = await createSeededInMemoryDatabase();
    const app = createApp(db);

    try {
      const response = await requestApp(app, {
        method: "POST",
        url: "/sessions",
        body: {
          agentId: "agent-001",
          leadIds: ["lead-001", "missing-lead"]
        }
      });

      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        error: "Unknown lead id: missing-lead",
        leadId: "missing-lead"
      });

      await expect(db.all<{ id: string }>("SELECT id FROM dialer_sessions")).resolves.toEqual([]);
      await expect(db.all<{ session_id: string }>("SELECT session_id FROM session_queue_leads"))
        .resolves.toEqual([]);
    } finally {
      await db.close();
    }
  });
});

interface TestRequest {
  method: "GET" | "POST";
  url: string;
  body?: object;
}

interface ScheduledTimer {
  delayMs: number;
  callback: () => void | Promise<void>;
}

interface ManualScheduler extends TimerScheduler {
  scheduled: ScheduledTimer[];
  runNext(): Promise<void>;
}

interface SessionResponse {
  calls: Array<{
    leadId: string;
    status: string;
  }>;
}

function activeCalls(session: SessionResponse) {
  return session.calls.filter((call) => call.status === "RINGING");
}

function queuedOutcomes(outcomes: TerminalCallStatus[]): () => TerminalCallStatus {
  return () => {
    const outcome = outcomes.shift();
    if (!outcome) {
      throw new Error("No queued outcome left");
    }

    return outcome;
  };
}

function createManualScheduler(): ManualScheduler {
  const scheduled: ScheduledTimer[] = [];

  return {
    scheduled,
    setTimeout(callback, delayMs) {
      scheduled.push({ callback, delayMs });
    },
    async runNext() {
      const next = scheduled.shift();
      if (!next) {
        throw new Error("No scheduled timer to run");
      }

      await next.callback();
    }
  };
}

async function requestApp(app: Express, request: TestRequest) {
  const response = await inject(app, {
    method: request.method,
    url: request.url,
    payload: request.body,
    headers: {
      "content-type": "application/json"
    }
  });

  return {
    status: response.statusCode,
    body: response.payload ? JSON.parse(response.payload) : undefined
  };
}
