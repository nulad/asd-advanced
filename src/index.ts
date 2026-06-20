import { createSeededInMemoryDatabase } from "./db/sqlite.js";
import { getAllLeads } from "./leads/repository.js";

async function main(): Promise<void> {
  const db = await createSeededInMemoryDatabase();
  const tables = await db.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  );
  const leads = await getAllLeads(db);

  console.log(
    `Initialized in-memory SQLite database with ${tables.length} tables and ${leads.length} leads.`
  );
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
