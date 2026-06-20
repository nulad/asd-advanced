import inject from "light-my-request";
import type { Express } from "express";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createSeededInMemoryDatabase } from "../src/db/sqlite.js";

describe("sessions API", () => {
  it("creates a running session with an ordered queue and no calls", async () => {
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
        status: "RUNNING",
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
