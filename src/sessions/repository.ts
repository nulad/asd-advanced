import { randomUUID } from "node:crypto";
import type { DatabaseConnection } from "../db/types.js";
import { getLeadById } from "../leads/repository.js";

export type SessionStatus = "CREATED" | "RUNNING" | "STOPPED";
export type CallStatus =
  | "RINGING"
  | "CONNECTED"
  | "NO_ANSWER"
  | "BUSY"
  | "VOICEMAIL"
  | "CANCELED_BY_DIALER";

export type TerminalCallStatus = Exclude<CallStatus, "RINGING">;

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
  calls: Call[];
}

export interface Call {
  id: string;
  leadId: string;
  sessionId: string;
  status: CallStatus;
  startedAt: string;
  endedAt: string | null;
  providerCallId: string;
  crmSynced: boolean;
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

interface CallRow {
  id: string;
  lead_id: string;
  session_id: string;
  status: CallStatus;
  started_at: string;
  ended_at: string | null;
  provider_call_id: string;
  crm_synced: 0 | 1;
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

  await db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO dialer_sessions (id, agent_id, status)
       VALUES (?, ?, 'CREATED')`,
      [sessionId, input.agentId]
    );

    for (const [position, leadId] of input.leadIds.entries()) {
      await tx.run(
        `INSERT INTO session_queue_leads (session_id, lead_id, position)
         VALUES (?, ?, ?)`,
        [sessionId, leadId, position]
      );
    }
  });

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

  const callRows = await db.all<CallRow>(
    `SELECT calls.id,
            calls.lead_id,
            calls.session_id,
            calls.status,
            calls.started_at,
            calls.ended_at,
            calls.provider_call_id,
            calls.crm_synced
     FROM calls
     JOIN session_queue_leads
       ON session_queue_leads.session_id = calls.session_id
      AND session_queue_leads.lead_id = calls.lead_id
     WHERE calls.session_id = ?
     ORDER BY session_queue_leads.position`,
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
    calls: callRows.map(mapCallRow)
  };
}

function mapCallRow(row: CallRow): Call {
  return {
    id: row.id,
    leadId: row.lead_id,
    sessionId: row.session_id,
    status: row.status,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    providerCallId: row.provider_call_id,
    crmSynced: row.crm_synced === 1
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
