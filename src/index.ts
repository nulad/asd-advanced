import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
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

  // Built React bundle lives at <repo>/frontend/dist; from compiled
  // dist/index.js that is ../frontend/dist. Skip static serving in dev where
  // the bundle is not built (Vite's dev server handles the frontend instead).
  const staticDir =
    process.env.STATIC_DIR ?? fileURLToPath(new URL("../frontend/dist", import.meta.url));
  const serveStatic = existsSync(staticDir);
  if (serveStatic) {
    console.log(`Serving frontend bundle from ${staticDir}`);
  } else {
    console.log(`No frontend bundle at ${staticDir}; running API only.`);
  }

  const port = Number(process.env.PORT ?? 3000);
  const app = createApp(db, serveStatic ? { staticDir } : {});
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
