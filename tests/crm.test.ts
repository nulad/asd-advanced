import inject from "light-my-request";
import type { Express } from "express";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import {
  getLeadCrmActivities,
  getMockCrmActivities,
  syncTerminalCallToCrm
} from "../src/crm/repository.js";
import { createSeededInMemoryDatabase } from "../src/db/sqlite.js";
import type { TimerScheduler } from "../src/dialer/service.js";

describe("mock CRM sync", () => {
  it("upserts/backfills contact data, writes both activity records, and marks calls synced", async () => {
    const db = await createSeededInMemoryDatabase();
    const scheduler = createManualScheduler();
    const app = createApp(db, {
      dialer: {
        simulation: {
          nextRingDelayMs: () => 2500,
          nextOutcome: () => "VOICEMAIL"
        },
        scheduler
      }
    });

    try {
      await db.run(
        `INSERT INTO leads (id, name, company, phone, email, crm_external_id)
         VALUES (?, ?, ?, ?, ?, NULL)`,
        ["lead-007", "Dr. Sara Wong", "Clementi Medical Group", "+65 6777 0101", null]
      );

      const created = await requestApp(app, {
        method: "POST",
        url: "/sessions",
        body: {
          agentId: "agent-crm-001",
          leadIds: ["lead-007"]
        }
      });

      await requestApp(app, {
        method: "POST",
        url: `/sessions/${created.body.id}/start`
      });
      await scheduler.runNext();

      const session = await requestApp(app, {
        method: "GET",
        url: `/sessions/${created.body.id}`
      });
      const call = session.body.calls[0];

      expect(call).toMatchObject({
        leadId: "lead-007",
        status: "VOICEMAIL",
        crmSynced: true
      });

      const lead = await db.get<{ crm_external_id: string }>(
        `SELECT crm_external_id
         FROM leads
         WHERE id = ?`,
        ["lead-007"]
      );
      expect(lead?.crm_external_id).toBe("mock-crm-contact-lead-007");

      const contacts = await requestApp(app, {
        method: "GET",
        url: "/mock-crm/contacts"
      });
      expect(contacts.body).toEqual([
        {
          crmExternalId: "mock-crm-contact-lead-007",
          name: "Dr. Sara Wong",
          company: "Clementi Medical Group",
          phone: "+65 6777 0101",
          email: null
        }
      ]);

      const mockActivities = await requestApp(app, {
        method: "GET",
        url: "/mock-crm/activities"
      });
      expect(mockActivities.body).toEqual([
        {
          id: expect.any(String),
          crmExternalId: "mock-crm-contact-lead-007",
          callId: call.id,
          disposition: "VOICEMAIL",
          notes: "Mock dialer call ended with VOICEMAIL",
          createdAt: expect.any(String)
        }
      ]);

      const leadActivities = await requestApp(app, {
        method: "GET",
        url: "/leads/lead-007/crm-activities"
      });
      expect(leadActivities.body).toEqual([
        {
          id: expect.any(String),
          leadId: "lead-007",
          crmExternalId: "mock-crm-contact-lead-007",
          type: "CALL",
          callId: call.id,
          disposition: "VOICEMAIL",
          notes: "Mock dialer call ended with VOICEMAIL",
          createdAt: expect.any(String)
        }
      ]);
    } finally {
      await db.close();
    }
  });

  it("uses existing CRM ids for seeded leads and syncs forced cancellations", async () => {
    const db = await createSeededInMemoryDatabase();
    const scheduler = createManualScheduler();
    const app = createApp(db, {
      dialer: {
        simulation: {
          nextRingDelayMs: () => 2500,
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
          agentId: "agent-crm-002",
          leadIds: ["lead-001", "lead-002"]
        }
      });

      await requestApp(app, {
        method: "POST",
        url: `/sessions/${created.body.id}/start`
      });
      await scheduler.runNext();

      const contacts = await requestApp(app, {
        method: "GET",
        url: "/mock-crm/contacts"
      });
      expect(contacts.body.map((contact: { crmExternalId: string }) => contact.crmExternalId))
        .toEqual(["crm-contact-001", "crm-contact-002"]);

      const mockActivities = await requestApp(app, {
        method: "GET",
        url: "/mock-crm/activities"
      });
      expect(mockActivities.body.map((activity: { disposition: string }) => activity.disposition))
        .toEqual(["CONNECTED", "CANCELED_BY_DIALER"]);

      const session = await requestApp(app, {
        method: "GET",
        url: `/sessions/${created.body.id}`
      });
      expect(session.body.calls).toEqual([
        expect.objectContaining({ leadId: "lead-001", status: "CONNECTED", crmSynced: true }),
        expect.objectContaining({
          leadId: "lead-002",
          status: "CANCELED_BY_DIALER",
          crmSynced: true
        })
      ]);
    } finally {
      await db.close();
    }
  });

  it("orders activities by insertion order when their timestamps tie", async () => {
    // When the winner connects and force-cancels the other line, both CRM
    // activities are written with the same created_at. The read order must be
    // deterministic (insertion order), not a tiebreak on the random id.
    const db = await createSeededInMemoryDatabase();

    try {
      const sameTime = "2026-01-01T00:00:00.000Z";
      // Ids are chosen so their lexical order is the REVERSE of insertion order:
      // an `ORDER BY created_at, id` would flip the rows, an insertion-order
      // tiebreak keeps them as written.
      await db.run(
        `INSERT INTO crm_activities
           (id, lead_id, crm_external_id, type, call_id, disposition, notes, created_at)
         VALUES (?, ?, ?, 'CALL', ?, ?, NULL, ?)`,
        ["zzz-winner", "lead-001", "crm-contact-001", "call-conn", "CONNECTED", sameTime]
      );
      await db.run(
        `INSERT INTO crm_activities
           (id, lead_id, crm_external_id, type, call_id, disposition, notes, created_at)
         VALUES (?, ?, ?, 'CALL', ?, ?, NULL, ?)`,
        ["aaa-canceled", "lead-001", "crm-contact-001", "call-cancel", "CANCELED_BY_DIALER", sameTime]
      );

      await db.run(
        `INSERT INTO mock_crm_activities (id, crm_external_id, call_id, disposition, notes, created_at)
         VALUES (?, ?, ?, ?, NULL, ?)`,
        ["zzz-winner", "crm-contact-001", "call-conn", "CONNECTED", sameTime]
      );
      await db.run(
        `INSERT INTO mock_crm_activities (id, crm_external_id, call_id, disposition, notes, created_at)
         VALUES (?, ?, ?, ?, NULL, ?)`,
        ["aaa-canceled", "crm-contact-001", "call-cancel", "CANCELED_BY_DIALER", sameTime]
      );

      const leadActivities = await getLeadCrmActivities(db, "lead-001");
      expect(leadActivities.map((activity) => activity.disposition)).toEqual([
        "CONNECTED",
        "CANCELED_BY_DIALER"
      ]);

      const mockActivities = await getMockCrmActivities(db);
      expect(mockActivities.map((activity) => activity.disposition)).toEqual([
        "CONNECTED",
        "CANCELED_BY_DIALER"
      ]);
    } finally {
      await db.close();
    }
  });

  it("does not duplicate CRM records when sync is attempted repeatedly", async () => {
    const db = await createSeededInMemoryDatabase();
    const scheduler = createManualScheduler();
    const app = createApp(db, {
      dialer: {
        simulation: {
          nextRingDelayMs: () => 2500,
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
          agentId: "agent-crm-003",
          leadIds: ["lead-001"]
        }
      });

      await requestApp(app, {
        method: "POST",
        url: `/sessions/${created.body.id}/start`
      });
      await scheduler.runNext();

      const session = await requestApp(app, {
        method: "GET",
        url: `/sessions/${created.body.id}`
      });
      const call = session.body.calls[0];

      await syncTerminalCallToCrm(db, call.id, new Date().toISOString());
      await syncTerminalCallToCrm(db, call.id, new Date().toISOString());

      await expect(
        db.all<{ id: string }>("SELECT id FROM crm_activities WHERE call_id = ?", [call.id])
      ).resolves.toHaveLength(1);
      await expect(
        db.all<{ id: string }>("SELECT id FROM mock_crm_activities WHERE call_id = ?", [call.id])
      ).resolves.toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  it("keeps call_id uniqueness as the hard idempotency safety net", async () => {
    const db = await createSeededInMemoryDatabase();

    try {
      await db.run(
        `INSERT INTO crm_activities
           (id, lead_id, crm_external_id, type, call_id, disposition, notes, created_at)
         VALUES (?, ?, ?, 'CALL', ?, ?, NULL, ?)`,
        ["activity-001", "lead-001", "crm-contact-001", "call-001", "BUSY", "2026-01-01T00:00:00.000Z"]
      );

      await expect(
        db.run(
          `INSERT INTO crm_activities
             (id, lead_id, crm_external_id, type, call_id, disposition, notes, created_at)
           VALUES (?, ?, ?, 'CALL', ?, ?, NULL, ?)`,
          [
            "activity-002",
            "lead-001",
            "crm-contact-001",
            "call-001",
            "NO_ANSWER",
            "2026-01-01T00:00:01.000Z"
          ]
        )
      ).rejects.toThrow();

      await db.run(
        `INSERT INTO mock_crm_activities
           (id, crm_external_id, call_id, disposition, notes, created_at)
         VALUES (?, ?, ?, ?, NULL, ?)`,
        ["mock-activity-001", "crm-contact-001", "call-001", "BUSY", "2026-01-01T00:00:00.000Z"]
      );

      await expect(
        db.run(
          `INSERT INTO mock_crm_activities
             (id, crm_external_id, call_id, disposition, notes, created_at)
           VALUES (?, ?, ?, ?, NULL, ?)`,
          [
            "mock-activity-002",
            "crm-contact-001",
            "call-001",
            "NO_ANSWER",
            "2026-01-01T00:00:01.000Z"
          ]
        )
      ).rejects.toThrow();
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
