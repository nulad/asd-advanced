import { createInMemoryDatabase } from "./db/sqlite.js";

async function main(): Promise<void> {
  const db = await createInMemoryDatabase();
  const tables = await db.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  );

  console.log(`Initialized in-memory SQLite database with ${tables.length} tables.`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
