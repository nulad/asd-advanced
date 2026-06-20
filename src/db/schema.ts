import type { DatabaseConnection } from "./types.js";

export const schemaSql = `
CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  company TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  crm_external_id TEXT
);

CREATE TABLE IF NOT EXISTS dialer_sessions (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  winner_call_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('CREATED','RUNNING','STOPPED')),
  attempted INTEGER NOT NULL DEFAULT 0,
  connected INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  canceled INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS session_queue_leads (
  session_id TEXT NOT NULL REFERENCES dialer_sessions(id),
  lead_id TEXT NOT NULL REFERENCES leads(id),
  position INTEGER NOT NULL,
  dequeued_at TEXT,
  PRIMARY KEY (session_id, lead_id)
);

CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id),
  session_id TEXT NOT NULL REFERENCES dialer_sessions(id),
  status TEXT NOT NULL CHECK(status IN ('RINGING','CONNECTED','NO_ANSWER','BUSY','VOICEMAIL','CANCELED_BY_DIALER')),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  provider_call_id TEXT NOT NULL,
  crm_synced INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS crm_activities (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id),
  crm_external_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'CALL',
  call_id TEXT NOT NULL UNIQUE,
  disposition TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mock_crm_contacts (
  crm_external_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  company TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT
);

CREATE TABLE IF NOT EXISTS mock_crm_activities (
  id TEXT PRIMARY KEY,
  crm_external_id TEXT NOT NULL,
  call_id TEXT NOT NULL UNIQUE,
  disposition TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL
);
`;

export async function createSchema(db: DatabaseConnection): Promise<void> {
  await db.exec(schemaSql);
}
