import { describe, expect, it } from "vitest";
import { createSeededInMemoryDatabase } from "../src/db/sqlite.js";
import { getAllLeads, getLeadById, seedClinicLeads } from "../src/leads/repository.js";

describe("lead data access", () => {
  it("seeds the SME clinic leads with the expected count and shape", async () => {
    const db = await createSeededInMemoryDatabase();

    try {
      const leads = await getAllLeads(db);

      expect(leads).toHaveLength(seedClinicLeads.length);
      expect(leads.length).toBeGreaterThanOrEqual(4);
      expect(leads.length).toBeLessThanOrEqual(8);
      expect(leads[0]).toEqual({
        id: "lead-001",
        name: "Dr. Amelia Tan",
        company: "Tanjong Pagar Family Clinic",
        phone: "+65 6221 4300",
        email: "amelia.tan@tpfamily.sg",
        crmExternalId: "crm-contact-001"
      });
    } finally {
      await db.close();
    }
  });

  it("returns every lead in stable id order", async () => {
    const db = await createSeededInMemoryDatabase();

    try {
      await expect(getAllLeads(db)).resolves.toEqual(seedClinicLeads);
    } finally {
      await db.close();
    }
  });

  it("returns one lead by id", async () => {
    const db = await createSeededInMemoryDatabase();

    try {
      await expect(getLeadById(db, "lead-003")).resolves.toEqual({
        id: "lead-003",
        name: "Dr. Priya Nair",
        company: "Serangoon Community Medical",
        phone: "+65 6288 2044",
        email: "priya.nair@serangoonmedical.sg",
        crmExternalId: "crm-contact-003"
      });
    } finally {
      await db.close();
    }
  });

  it("returns undefined when a lead id does not exist", async () => {
    const db = await createSeededInMemoryDatabase();

    try {
      await expect(getLeadById(db, "missing-lead")).resolves.toBeUndefined();
    } finally {
      await db.close();
    }
  });
});
