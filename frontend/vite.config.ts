/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The Node backend serves the built static files in production (single origin).
// In dev, proxy API calls to the backend so the frontend can use same-origin paths.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/leads": "http://localhost:3000",
      "/sessions": "http://localhost:3000",
      "/mock-crm": "http://localhost:3000"
    }
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    css: true
  }
});
