import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    environment: "node",
    // bcrypt cost-12 dominates the auth tests, and this VM has 1.5 shared
    // CPUs — under parallel load the slowest tests (isolation cases 8/9)
    // can exceed vitest's 5s default and time out with no assertion
    // failing (a flaky 202/203 run was already recorded before SaaS v2).
    // 30s is a harness allowance only; no test logic is affected.
    testTimeout: 30000,
  },
});
