import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@gopaas-sign/contracts": path.resolve(
        __dirname,
        "packages/contracts/src/index.ts",
      ),
      "@gopaas-sign/evidence-verify": path.resolve(
        __dirname,
        "packages/evidence-verify/src/index.ts",
      ),
    },
  },
  test: {
    include: [
      "tests/**/*.test.ts",
      "packages/**/src/**/*.test.ts",
    ],
    exclude: ["**/node_modules/**", "**/dist/**", "tests/e2e/**"],
    testTimeout: 30_000,
    passWithNoTests: true,
  },
});
