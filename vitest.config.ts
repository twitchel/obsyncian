import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Integration tests require a running CouchDB and are opt-in via their own
    // config (npm run test:integration). Keep the default run network-free.
    exclude: ["tests/integration/**", "node_modules/**"],
  },
});
