import { randomUUID } from "node:crypto";
import { syncTerminalCallToCrmInTransaction } from "../crm/repository.js";
import type { DatabaseConnection } from "../db/types.js";
import {
  type Call,
  type CallStatus,
  getSessionById,
  type Session,
  type SessionStatus,
  type TerminalCallStatus
} from "../sessions/repository.js";

export interface CallSimulation {
  nextRingDelayMs(): number;
  nextOutcome(): TerminalCallStatus;
  now(): Date;
}

export interface DialerServiceOptions {
  simulation?: Partial<CallSimulation>;
  scheduler?: TimerScheduler;
}

export interface TimerScheduler {
  setTimeout(callback: () => void | Promise<void>, delayMs: number): void;
}

interface SessionStatusRow {
  status: SessionStatus;
  winner_call_id: string | null;
}

interface ActiveCallCountRow {
  active_count: number;
}

interface NextQueuedLeadRow {
  lead_id: string;
}

interface CallSessionRow {
  session_id: string;
  status: CallStatus;
}

const maxActiveCalls = 2;

export class DialerService {
  private readonly simulation: CallSimulation;
  private readonly scheduler: TimerScheduler;

  constructor(
    private readonly db: DatabaseConnection,
    options: DialerServiceOptions = {}
  ) {
    this.simulation = {
      nextRingDelayMs: options.simulation?.nextRingDelayMs ?? defaultRingDelayMs,
      nextOutcome: options.simulation?.nextOutcome ?? defaultOutcome,
      now: options.simulation?.now ?? (() => new Date())
    };
    this.scheduler = options.scheduler ?? realTimerScheduler;
  }

  async startSession(sessionId: string): Promise<Session> {
    const started = await this.transitionSessionToRunning(sessionId);
    if (started) {
      const createdCalls = await this.pumpSession(sessionId);
      this.scheduleCalls(createdCalls);
    }

    const session = await getSessionById(this.db, sessionId);
    if (!session) {
      throw new SessionNotFoundError(sessionId);
    }

    return session;
  }

  async resolveCall(callId: string, outcome: TerminalCallStatus): Promise<void> {
    const sessionId = await this.db.transaction(async (tx) => {
      const call = await tx.get<CallSessionRow>(
        `SELECT session_id, status
         FROM calls
         WHERE id = ?`,
        [callId]
      );

      if (!call) {
        return undefined;
      }

      if (call.status !== "RINGING") {
        return undefined;
      }

      const endedAt = this.simulation.now().toISOString();

      if (outcome === "CONNECTED") {
        const winnerClaim = await tx.run(
          `UPDATE dialer_sessions
           SET winner_call_id = ?, status = 'STOPPED', connected = connected + 1
           WHERE id = ? AND status = 'RUNNING' AND winner_call_id IS NULL`,
          [callId, call.session_id]
        );

        if (winnerClaim.changes === 0) {
          return undefined;
        }

        const connectedResult = await tx.run(
          `UPDATE calls
           SET status = 'CONNECTED', ended_at = ?
           WHERE id = ? AND status = 'RINGING'`,
          [endedAt, callId]
        );

        if (connectedResult.changes === 0) {
          throw new Error(`Winning call ${callId} was not ringing`);
        }

        const canceledResult = await tx.run(
          `UPDATE calls
           SET status = 'CANCELED_BY_DIALER', ended_at = ?
           WHERE session_id = ? AND id <> ? AND status = 'RINGING'`,
          [endedAt, call.session_id, callId]
        );

        if (canceledResult.changes > 0) {
          await tx.run(
            `UPDATE dialer_sessions
             SET canceled = canceled + ?
             WHERE id = ?`,
            [canceledResult.changes, call.session_id]
          );
        }

        await syncTerminalCallToCrmInTransaction(tx, callId, endedAt);
        const canceledCalls = await tx.all<{ id: string }>(
          `SELECT id
           FROM calls
           WHERE session_id = ? AND status = 'CANCELED_BY_DIALER' AND crm_synced = 0`,
          [call.session_id]
        );

        for (const canceledCall of canceledCalls) {
          await syncTerminalCallToCrmInTransaction(tx, canceledCall.id, endedAt);
        }

        return undefined;
      }

      const result = await tx.run(
        `UPDATE calls
         SET status = ?, ended_at = ?
         WHERE id = ? AND status = 'RINGING'`,
        [outcome, endedAt, callId]
      );

      if (result.changes === 0) {
        return undefined;
      }

      await tx.run(
        `UPDATE dialer_sessions
         SET ${metricColumnFor(outcome)} = ${metricColumnFor(outcome)} + 1
         WHERE id = ?`,
        [call.session_id]
      );

      await syncTerminalCallToCrmInTransaction(tx, callId, endedAt);

      return call.session_id;
    });

    if (!sessionId) {
      return;
    }

    const createdCalls = await this.pumpSession(sessionId);
    this.scheduleCalls(createdCalls);
  }

  private async transitionSessionToRunning(sessionId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const result = await tx.run(
        `UPDATE dialer_sessions
         SET status = 'RUNNING'
         WHERE id = ? AND status = 'CREATED'`,
        [sessionId]
      );

      if (result.changes === 1) {
        return true;
      }

      const session = await tx.get<SessionStatusRow>(
        `SELECT status, winner_call_id
         FROM dialer_sessions
         WHERE id = ?`,
        [sessionId]
      );

      if (!session) {
        throw new SessionNotFoundError(sessionId);
      }

      if (session.status === "STOPPED") {
        throw new SessionAlreadyStoppedError(sessionId);
      }

      return false;
    });
  }

  private async pumpSession(sessionId: string): Promise<Call[]> {
    return this.db.transaction(async (tx) => {
      const session = await tx.get<SessionStatusRow>(
        `SELECT status, winner_call_id
         FROM dialer_sessions
         WHERE id = ?`,
        [sessionId]
      );

      if (!session || session.status !== "RUNNING" || session.winner_call_id !== null) {
        return [];
      }

      const activeCount = await countActiveCalls(tx, sessionId);
      const availableSlots = maxActiveCalls - activeCount;
      if (availableSlots <= 0) {
        return [];
      }

      const queuedLeads = await tx.all<NextQueuedLeadRow>(
        `SELECT lead_id
         FROM session_queue_leads
         WHERE session_id = ? AND dequeued_at IS NULL
         ORDER BY position
         LIMIT ?`,
        [sessionId, availableSlots]
      );

      if (queuedLeads.length === 0) {
        if (activeCount === 0) {
          await tx.run(
            `UPDATE dialer_sessions
             SET status = 'STOPPED'
             WHERE id = ? AND status = 'RUNNING'`,
            [sessionId]
          );
        }
        return [];
      }

      const calls: Call[] = [];

      for (const queuedLead of queuedLeads) {
        const activeCountBeforeClaim = await countActiveCalls(tx, sessionId);
        if (activeCountBeforeClaim >= maxActiveCalls) {
          break;
        }

        const now = this.simulation.now().toISOString();
        const queueClaim = await tx.run(
          `UPDATE session_queue_leads
           SET dequeued_at = ?
           WHERE session_id = ? AND lead_id = ? AND dequeued_at IS NULL`,
          [now, sessionId, queuedLead.lead_id]
        );

        if (queueClaim.changes === 0) {
          continue;
        }

        const call: Call = {
          id: randomUUID(),
          leadId: queuedLead.lead_id,
          sessionId,
          status: "RINGING",
          startedAt: now,
          endedAt: null,
          providerCallId: `mock-call-${randomUUID()}`,
          crmSynced: false
        };

        await tx.run(
          `INSERT INTO calls (id, lead_id, session_id, status, started_at, provider_call_id)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [call.id, call.leadId, call.sessionId, call.status, call.startedAt, call.providerCallId]
        );

        await tx.run(
          `UPDATE dialer_sessions
           SET attempted = attempted + 1
           WHERE id = ?`,
          [sessionId]
        );

        calls.push(call);
      }

      return calls;
    });
  }

  private scheduleCalls(calls: Call[]): void {
    for (const call of calls) {
      const delayMs = this.simulation.nextRingDelayMs();
      this.scheduler.setTimeout(() => {
        const outcome = this.simulation.nextOutcome();
        return this.resolveCall(call.id, outcome).catch((error: unknown) => {
          console.error(error);
        });
      }, delayMs);
    }
  }
}

export class SessionNotFoundError extends Error {
  constructor(readonly sessionId: string) {
    super(`Session not found: ${sessionId}`);
  }
}

export class SessionAlreadyStoppedError extends Error {
  constructor(readonly sessionId: string) {
    super(`Session is already stopped: ${sessionId}`);
  }
}

async function countActiveCalls(db: DatabaseConnection, sessionId: string): Promise<number> {
  const row = await db.get<ActiveCallCountRow>(
    `SELECT COUNT(*) AS active_count
     FROM calls
     WHERE session_id = ? AND status = 'RINGING'`,
    [sessionId]
  );

  return row?.active_count ?? 0;
}

function metricColumnFor(outcome: TerminalCallStatus): "connected" | "failed" | "canceled" {
  if (outcome === "CONNECTED") {
    return "connected";
  }

  if (outcome === "CANCELED_BY_DIALER") {
    return "canceled";
  }

  return "failed";
}

function defaultRingDelayMs(): number {
  return randomInt(2000, 6000);
}

function defaultOutcome(): TerminalCallStatus {
  const roll = Math.random();

  if (roll < 0.3) {
    return "CONNECTED";
  }

  if (roll < 0.65) {
    return "NO_ANSWER";
  }

  if (roll < 0.85) {
    return "VOICEMAIL";
  }

  return "BUSY";
}

function randomInt(minInclusive: number, maxInclusive: number): number {
  return Math.floor(Math.random() * (maxInclusive - minInclusive + 1)) + minInclusive;
}

const realTimerScheduler: TimerScheduler = {
  setTimeout(callback, delayMs) {
    setTimeout(() => {
      void callback();
    }, delayMs);
  }
};
