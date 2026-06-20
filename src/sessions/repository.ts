import { randomUUID } from "node:crypto";
import type { DatabaseConnection } from "../db/types.js";
import { getLeadById } from "../leads/repository.js";

export type SessionStatus = "RUNNING" | "STOPPED";

export interface Session {
  id: string;
  agentId: string;
  winnerCallId: string | null;
  status: SessionStatus;
  attempted: number;
  connected: number;
  failed: number;
  canceled: number;
  queue: SessionQueueLead[];
  calls: never[];
}

export interface SessionQueueLead {
  leadId: string;
  position: number;
  dequeuedAt: string | null;
}

interface SessionRow {
  id: string;
  agent_id: string;
  winner_call_id: string | null;
  status: SessionStatus;
  attempted: number;
  connected: number;
  failed: number;
  canceled: number;
}

interface SessionQueueLeadRow {
  lead_id: string;
  position: number;
  dequeued_at: string | null;
}

export interface CreateSessionInput {
  agentId: string;
  leadIds: string[];
}

export async function createSession(
  db: DatabaseConnection,
  input: CreateSessionInput
): Promise<Session> {
  await assertLeadIdsExist(db, input.leadIds);

  const sessionId = randomUUID();

  await db.exec("BEGIN");
  try {
    await db.run(
      `INSERT INTO dialer_sessions (id, agent_id, status)
       VALUES (?, ?, 'RUNNING')`,
      [sessionId, input.agentId]
    );

    for (const [position, leadId] of input.leadIds.entries()) {
      await db.run(
        `INSERT INTO session_queue_leads (session_id, lead_id, position)
         VALUES (?, ?, ?)`,
        [sessionId, leadId, position]
      );
    }

    await db.exec("COMMIT");
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }

  const session = await getSessionById(db, sessionId);
  if (!session) {
    throw new Error(`Session ${sessionId} was not found after creation`);
  }

  return session;
}

export async function getSessionById(
  db: DatabaseConnection,
  sessionId: string
): Promise<Session | undefined> {
  const row = await db.get<SessionRow>(
    `SELECT id, agent_id, winner_call_id, status, attempted, connected, failed, canceled
     FROM dialer_sessions
     WHERE id = ?`,
    [sessionId]
  );

  if (!row) {
    return undefined;
  }

  const queueRows = await db.all<SessionQueueLeadRow>(
    `SELECT lead_id, position, dequeued_at
     FROM session_queue_leads
     WHERE session_id = ?
     ORDER BY position`,
    [sessionId]
  );

  return {
    id: row.id,
    agentId: row.agent_id,
    winnerCallId: row.winner_call_id,
    status: row.status,
    attempted: row.attempted,
    connected: row.connected,
    failed: row.failed,
    canceled: row.canceled,
    queue: queueRows.map((queueRow) => ({
      leadId: queueRow.lead_id,
      position: queueRow.position,
      dequeuedAt: queueRow.dequeued_at
    })),
    calls: []
  };
}

async function assertLeadIdsExist(db: DatabaseConnection, leadIds: string[]): Promise<void> {
  for (const leadId of leadIds) {
    const lead = await getLeadById(db, leadId);
    if (!lead) {
      throw new UnknownLeadError(leadId);
    }
  }
}

export class UnknownLeadError extends Error {
  constructor(readonly leadId: string) {
    super(`Unknown lead id: ${leadId}`);
  }
}
