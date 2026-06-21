import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import inject from "light-my-request";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createSeededInMemoryDatabase } from "../src/db/sqlite.js";

// Smoke test for Phase 10: the Node backend must serve the built React bundle
// (single origin), expose a health check, and keep the API reachable. A fake
// static dir stands in for `frontend/dist` so the test does not depend on a
// prior `vite build`.
describe("single-origin static serving (smoke)", () => {
  const indexHtml = "<!doctype html><title>Dialer</title><div id=\"root\"></div>";
  let staticDir: string;

  beforeEach(() => {
    staticDir = mkdtempSync(join(tmpdir(), "asd-static-"));
    writeFileSync(join(staticDir, "index.html"), indexHtml);
    mkdirSync(join(staticDir, "assets"));
    writeFileSync(join(staticDir, "assets", "app.js"), "console.log('app')");
  });

  afterEach(() => {
    rmSync(staticDir, { recursive: true, force: true });
  });

  it("serves the bundle, health, SPA fallback, and the API on one origin", async () => {
    const db = await createSeededInMemoryDatabase();
    const app = createApp(db, { staticDir });

    try {
      const root = await inject(app, { method: "GET", url: "/" });
      expect(root.statusCode).toBe(200);
      expect(root.payload).toContain('id="root"');

      const asset = await inject(app, { method: "GET", url: "/assets/app.js" });
      expect(asset.statusCode).toBe(200);
      expect(asset.payload).toContain("console.log");

      const health = await inject(app, { method: "GET", url: "/health" });
      expect(health.statusCode).toBe(200);
      expect(JSON.parse(health.payload)).toEqual({ status: "ok" });

      // Unknown client-side path falls back to the SPA shell, not a 404.
      const spa = await inject(app, { method: "GET", url: "/anything/clientside" });
      expect(spa.statusCode).toBe(200);
      expect(spa.payload).toContain('id="root"');

      // The documented API contract still returns JSON on the same origin.
      const leads = await inject(app, { method: "GET", url: "/leads" });
      expect(leads.statusCode).toBe(200);
      expect(JSON.parse(leads.payload).length).toBeGreaterThanOrEqual(4);

      const missingSession = await inject(app, { method: "GET", url: "/sessions/does-not-exist" });
      expect(missingSession.statusCode).toBe(404);
      expect(JSON.parse(missingSession.payload)).toEqual({ error: "Session not found" });
    } finally {
      await db.close();
    }
  });

  it("still runs as a pure API when no static dir is configured", async () => {
    const db = await createSeededInMemoryDatabase();
    const app = createApp(db);

    try {
      const health = await inject(app, { method: "GET", url: "/health" });
      expect(health.statusCode).toBe(200);

      // Without a static bundle there is no SPA fallback, so unknown GETs 404.
      const unknown = await inject(app, { method: "GET", url: "/anything/clientside" });
      expect(unknown.statusCode).toBe(404);
    } finally {
      await db.close();
    }
  });
});
