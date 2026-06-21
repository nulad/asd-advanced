import { defineConfig } from "vitest/config";

// Backend test suite only. The frontend is a separate package with its own
// vitest config (jsdom environment); run it via `npm test` inside frontend/.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["frontend/**", "node_modules/**", "dist/**"]
  }
});
