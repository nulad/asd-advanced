import { randomUUID } from "node:crypto";
import type { DatabaseConnection } from "../db/types.js";
import type { TerminalCallStatus } from "../sessions/repository.js";

export interface MockCrmContact {
  crmExternalId: string;
  name: string;
  company: string;
  phone: string;
  email: string | null;
}

export interface MockCrmActivity {
  id: string;
  crmExternalId: string;
  callId: string;
  disposition: TerminalCallStatus;
  notes: string | null;
  createdAt: string;
}

export interface CrmActivity {
  id: string;
  leadId: string;
  crmExternalId: string;
  type: "CALL";
  callId: string;
  disposition: TerminalCallStatus;
  notes: string | null;
  createdAt: string;
}

interface TerminalCallRow {
  id: string;
  lead_id: string;
  status: TerminalCallStatus;
  crm_synced: 0 | 1;
}

interface LeadRow {
  id: string;
  name: string;
  company: string;
  phone: string;
  email: string | null;
  crm_external_id: string | null;
}

interface CrmActivityRow {
  id: string;
  lead_id: string;
  crm_external_id: string;
  type: "CALL";
  call_id: string;
  disposition: TerminalCallStatus;
  notes: string | null;
  created_at: string;
}

interface MockCrmContactRow {
  crm_external_id: string;
  name: string;
  company: string;
  phone: string;
  email: string | null;
}

interface MockCrmActivityRow {
  id: string;
  crm_external_id: string;
  call_id: string;
  disposition: TerminalCallStatus;
  notes: string | null;
  created_at: string;
}

export async function syncTerminalCallToCrm(
  db: DatabaseConnection,
  callId: string,
  createdAt: string
): Promise<void> {
  await db.transaction((tx) => syncTerminalCallToCrmInTransaction(tx, callId, createdAt));
}

export async function syncTerminalCallToCrmInTransaction(
  db: DatabaseConnection,
  callId: string,
  createdAt: string
): Promise<void> {
  const call = await db.get<TerminalCallRow>(
    `SELECT id, lead_id, status, crm_synced
     FROM calls
     WHERE id = ?`,
    [callId]
  );

  if (!call || call.crm_synced === 1) {
    return;
  }

  const lead = await db.get<LeadRow>(
    `SELECT id, name, company, phone, email, crm_external_id
     FROM leads
     WHERE id = ?`,
    [call.lead_id]
  );

  if (!lead) {
    throw new Error(`Lead ${call.lead_id} was not found for call ${callId}`);
  }

  const crmExternalId = lead.crm_external_id ?? `mock-crm-contact-${lead.id}`;

  const contactUpdate = await db.run(
    `UPDATE mock_crm_contacts
     SET name = ?, company = ?, phone = ?, email = ?
     WHERE crm_external_id = ?`,
    [lead.name, lead.company, lead.phone, lead.email, crmExternalId]
  );

  if (contactUpdate.changes === 0) {
    await db.run(
      `INSERT INTO mock_crm_contacts (crm_external_id, name, company, phone, email)
       VALUES (?, ?, ?, ?, ?)`,
      [crmExternalId, lead.name, lead.company, lead.phone, lead.email]
    );
  }

  if (lead.crm_external_id === null) {
    await db.run(
      `UPDATE leads
       SET crm_external_id = ?
       WHERE id = ? AND crm_external_id IS NULL`,
      [crmExternalId, lead.id]
    );
  }

  const notes = `Mock dialer call ended with ${call.status}`;

  await db.run(
    `INSERT INTO crm_activities
       (id, lead_id, crm_external_id, type, call_id, disposition, notes, created_at)
     VALUES (?, ?, ?, 'CALL', ?, ?, ?, ?)`,
    [randomUUID(), lead.id, crmExternalId, call.id, call.status, notes, createdAt]
  );

  await db.run(
    `INSERT INTO mock_crm_activities
       (id, crm_external_id, call_id, disposition, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [randomUUID(), crmExternalId, call.id, call.status, notes, createdAt]
  );

  await db.run(
    `UPDATE calls
     SET crm_synced = 1
     WHERE id = ?`,
    [call.id]
  );
}

export async function getMockCrmContacts(db: DatabaseConnection): Promise<MockCrmContact[]> {
  const rows = await db.all<MockCrmContactRow>(
    `SELECT crm_external_id, name, company, phone, email
     FROM mock_crm_contacts
     ORDER BY crm_external_id`
  );

  return rows.map((row) => ({
    crmExternalId: row.crm_external_id,
    name: row.name,
    company: row.company,
    phone: row.phone,
    email: row.email
  }));
}

export async function getMockCrmActivities(db: DatabaseConnection): Promise<MockCrmActivity[]> {
  const rows = await db.all<MockCrmActivityRow>(
    `SELECT id, crm_external_id, call_id, disposition, notes, created_at
     FROM mock_crm_activities
     ORDER BY created_at, rowid`
  );

  return rows.map((row) => ({
    id: row.id,
    crmExternalId: row.crm_external_id,
    callId: row.call_id,
    disposition: row.disposition,
    notes: row.notes,
    createdAt: row.created_at
  }));
}

export async function getLeadCrmActivities(
  db: DatabaseConnection,
  leadId: string
): Promise<CrmActivity[]> {
  const rows = await db.all<CrmActivityRow>(
    `SELECT id, lead_id, crm_external_id, type, call_id, disposition, notes, created_at
     FROM crm_activities
     WHERE lead_id = ?
     ORDER BY created_at, rowid`,
    [leadId]
  );

  return rows.map((row) => ({
    id: row.id,
    leadId: row.lead_id,
    crmExternalId: row.crm_external_id,
    type: row.type,
    callId: row.call_id,
    disposition: row.disposition,
    notes: row.notes,
    createdAt: row.created_at
  }));
}
