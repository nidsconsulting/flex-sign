import { defineConfig, devices } from "@playwright/test";

// BASE_URL : instance déjà démarrée (ex. pile local-check http://127.0.0.1:8480).
const baseURL =
  process.env.BASE_URL ?? process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:5173";

export default defineConfig({
  testDir: ".",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  use: {
    baseURL,
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  // Start web only when explicitly requested; otherwise specs can skip.
  webServer: process.env.PLAYWRIGHT_WEB_SERVER
    ? {
        command: "pnpm --filter @gopaas-sign/web dev -- --host 127.0.0.1 --port 5173",
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      }
    : undefined,
});
