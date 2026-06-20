import { createSeededInMemoryDatabase } from "./db/sqlite.js";
import { getAllLeads } from "./leads/repository.js";
import { createApp } from "./app.js";

async function main(): Promise<void> {
  const db = await createSeededInMemoryDatabase();
  const tables = await db.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  );
  const leads = await getAllLeads(db);

  console.log(
    `Initialized in-memory SQLite database with ${tables.length} tables and ${leads.length} leads.`
  );

  const port = Number(process.env.PORT ?? 3000);
  const app = createApp(db);
  const server = app.listen(port);

  server.on("listening", () => {
    console.log(`API listening on http://localhost:${port}`);
  });

  server.on("error", (error: NodeJS.ErrnoException) => {
    console.error(`Failed to start API on port ${port}: ${error.message}`);
    process.exitCode = 1;
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
