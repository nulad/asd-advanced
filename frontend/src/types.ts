// Mirrors the backend API response shapes (src/leads/repository.ts and
// src/sessions/repository.ts). Kept as a hand-written contract since the
// frontend is a separate package from the Node backend.

export interface Lead {
  id: string;
  name: string;
  company: string;
  phone: string;
  email: string | null;
  crmExternalId: string | null;
}

export type SessionStatus = "CREATED" | "RUNNING" | "STOPPED";

export type CallStatus =
  | "RINGING"
  | "CONNECTED"
  | "NO_ANSWER"
  | "BUSY"
  | "VOICEMAIL"
  | "CANCELED_BY_DIALER";

export interface SessionQueueLead {
  leadId: string;
  position: number;
  dequeuedAt: string | null;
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
