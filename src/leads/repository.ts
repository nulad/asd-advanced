import type { DatabaseConnection } from "../db/types.js";

export interface Lead {
  id: string;
  name: string;
  company: string;
  phone: string;
  email: string | null;
  crmExternalId: string | null;
}

interface LeadRow {
  id: string;
  name: string;
  company: string;
  phone: string;
  email: string | null;
  crm_external_id: string | null;
}

export const seedClinicLeads: Lead[] = [
  {
    id: "lead-001",
    name: "Dr. Amelia Tan",
    company: "Tanjong Pagar Family Clinic",
    phone: "+65 6221 4300",
    email: "amelia.tan@tpfamily.sg",
    crmExternalId: "crm-contact-001"
  },
  {
    id: "lead-002",
    name: "Dr. Marcus Lim",
    company: "Orchard Health Partners",
    phone: "+65 6734 1188",
    email: "marcus.lim@orchardhealth.sg",
    crmExternalId: "crm-contact-002"
  },
  {
    id: "lead-003",
    name: "Dr. Priya Nair",
    company: "Serangoon Community Medical",
    phone: "+65 6288 2044",
    email: "priya.nair@serangoonmedical.sg",
    crmExternalId: "crm-contact-003"
  },
  {
    id: "lead-004",
    name: "Dr. Jonathan Koh",
    company: "Jurong East Care Clinic",
    phone: "+65 6562 7731",
    email: "jonathan.koh@jecare.sg",
    crmExternalId: "crm-contact-004"
  },
  {
    id: "lead-005",
    name: "Dr. Farah Rahman",
    company: "Bedok Wellness Practice",
    phone: "+65 6445 9012",
    email: "farah.rahman@bedokwellness.sg",
    crmExternalId: "crm-contact-005"
  },
  {
    id: "lead-006",
    name: "Dr. Chen Wei Ming",
    company: "Woodlands Primary Care",
    phone: "+65 6368 5570",
    email: "weiming.chen@woodlandspc.sg",
    crmExternalId: "crm-contact-006"
  }
];

export async function seedLeads(
  db: DatabaseConnection,
  leads: readonly Lead[] = seedClinicLeads
): Promise<void> {
  for (const lead of leads) {
    await db.run(
      `INSERT INTO leads (id, name, company, phone, email, crm_external_id)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      [lead.id, lead.name, lead.company, lead.phone, lead.email, lead.crmExternalId]
    );
  }
}

export async function getAllLeads(db: DatabaseConnection): Promise<Lead[]> {
  const rows = await db.all<LeadRow>(
    `SELECT id, name, company, phone, email, crm_external_id
     FROM leads
     ORDER BY id`
  );

  return rows.map(mapLeadRow);
}

export async function getLeadById(
  db: DatabaseConnection,
  id: string
): Promise<Lead | undefined> {
  const row = await db.get<LeadRow>(
    `SELECT id, name, company, phone, email, crm_external_id
     FROM leads
     WHERE id = ?`,
    [id]
  );

  return row ? mapLeadRow(row) : undefined;
}

function mapLeadRow(row: LeadRow): Lead {
  return {
    id: row.id,
    name: row.name,
    company: row.company,
    phone: row.phone,
    email: row.email,
    crmExternalId: row.crm_external_id
  };
}
