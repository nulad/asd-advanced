import { describe, expect, it } from "vitest";
import { createInMemoryDatabase } from "../src/db/sqlite.js";

interface TableRow {
  name: string;
}

interface TableInfoRow {
  name: string;
  type: string;
  notnull: 0 | 1;
  dflt_value: string | null;
  pk: number;
}

interface ForeignKeyRow {
  table: string;
  from: string;
  to: string;
}

interface IndexListRow {
  name: string;
  unique: 0 | 1;
}

interface IndexInfoRow {
  name: string;
}

interface SqliteMasterRow {
  sql: string;
}

const expectedTables = [
  "calls",
  "crm_activities",
  "dialer_sessions",
  "leads",
  "mock_crm_activities",
  "mock_crm_contacts",
  "session_queue_leads"
];

describe("database schema", () => {
  it("creates the phase 1 tables, constraints, and foreign key enforcement", async () => {
    const db = await createInMemoryDatabase();

    try {
      await expect(db.get<{ foreign_keys: 1 }>("PRAGMA foreign_keys")).resolves.toEqual({
        foreign_keys: 1
      });

      await expect(
        db.all<TableRow>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
        )
      ).resolves.toEqual(expectedTables.map((name) => ({ name })));

      await expect(columnNames(db, "leads")).resolves.toEqual([
        "id",
        "name",
        "company",
        "phone",
        "email",
        "crm_external_id"
      ]);
      await expect(primaryKeyColumns(db, "leads")).resolves.toEqual(["id"]);

      await expect(columnNames(db, "dialer_sessions")).resolves.toEqual([
        "id",
        "agent_id",
        "winner_call_id",
        "status",
        "attempted",
        "connected",
        "failed",
        "canceled"
      ]);
      await expect(defaultFor(db, "dialer_sessions", "attempted")).resolves.toBe("0");
      await expect(defaultFor(db, "dialer_sessions", "connected")).resolves.toBe("0");
      await expect(defaultFor(db, "dialer_sessions", "failed")).resolves.toBe("0");
      await expect(defaultFor(db, "dialer_sessions", "canceled")).resolves.toBe("0");

      await expect(primaryKeyColumns(db, "session_queue_leads")).resolves.toEqual([
        "session_id",
        "lead_id"
      ]);
      await expect(foreignKeys(db, "session_queue_leads")).resolves.toEqual(
        expect.arrayContaining([
          { from: "session_id", table: "dialer_sessions", to: "id" },
          { from: "lead_id", table: "leads", to: "id" }
        ])
      );

      await expect(foreignKeys(db, "calls")).resolves.toEqual(
        expect.arrayContaining([
          { from: "lead_id", table: "leads", to: "id" },
          { from: "session_id", table: "dialer_sessions", to: "id" }
        ])
      );
      await expect(defaultFor(db, "calls", "crm_synced")).resolves.toBe("0");

      await expect(foreignKeys(db, "crm_activities")).resolves.toEqual(
        expect.arrayContaining([{ from: "lead_id", table: "leads", to: "id" }])
      );
      await expect(defaultFor(db, "crm_activities", "type")).resolves.toBe("'CALL'");
      await expect(hasUniqueIndexOn(db, "crm_activities", "call_id")).resolves.toBe(true);
      await expect(hasUniqueIndexOn(db, "mock_crm_activities", "call_id")).resolves.toBe(true);

      await expect(primaryKeyColumns(db, "mock_crm_contacts")).resolves.toEqual([
        "crm_external_id"
      ]);

      await expect(tableSql(db, "dialer_sessions")).resolves.toContain(
        "CHECK(status IN ('CREATED','RUNNING','STOPPED'))"
      );
      await expect(tableSql(db, "calls")).resolves.toContain(
        "CHECK(status IN ('RINGING','CONNECTED','NO_ANSWER','BUSY','VOICEMAIL','CANCELED_BY_DIALER'))"
      );
    } finally {
      await db.close();
    }
  });
});

async function columnNames(db: Awaited<ReturnType<typeof createInMemoryDatabase>>, table: string) {
  const rows = await db.all<TableInfoRow>(`PRAGMA table_info(${table})`);
  return rows.map((row) => row.name);
}

async function primaryKeyColumns(
  db: Awaited<ReturnType<typeof createInMemoryDatabase>>,
  table: string
) {
  const rows = await db.all<TableInfoRow>(`PRAGMA table_info(${table})`);
  return rows
    .filter((row) => row.pk > 0)
    .sort((left, right) => left.pk - right.pk)
    .map((row) => row.name);
}

async function foreignKeys(db: Awaited<ReturnType<typeof createInMemoryDatabase>>, table: string) {
  const rows = await db.all<ForeignKeyRow>(`PRAGMA foreign_key_list(${table})`);
  return rows.map(({ from, table: referencedTable, to }) => ({
    from,
    table: referencedTable,
    to
  }));
}

async function defaultFor(
  db: Awaited<ReturnType<typeof createInMemoryDatabase>>,
  table: string,
  column: string
) {
  const rows = await db.all<TableInfoRow>(`PRAGMA table_info(${table})`);
  return rows.find((row) => row.name === column)?.dflt_value;
}

async function hasUniqueIndexOn(
  db: Awaited<ReturnType<typeof createInMemoryDatabase>>,
  table: string,
  column: string
) {
  const indexes = await db.all<IndexListRow>(`PRAGMA index_list(${table})`);
  const uniqueIndexes = indexes.filter((index) => index.unique === 1);

  for (const index of uniqueIndexes) {
    const columns = await db.all<IndexInfoRow>(`PRAGMA index_info(${index.name})`);
    if (columns.length === 1 && columns[0]?.name === column) {
      return true;
    }
  }

  return false;
}

async function tableSql(db: Awaited<ReturnType<typeof createInMemoryDatabase>>, table: string) {
  const row = await db.get<SqliteMasterRow>(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
    [table]
  );
  return row?.sql ?? "";
}
