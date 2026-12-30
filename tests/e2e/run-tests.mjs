import { spawnSync } from "node:child_process";

// Opt-in: browsers are large and not always installed in local/CI caches.
if (process.env.RUN_E2E !== "1") {
  console.log(
    "Skipping Playwright e2e (set RUN_E2E=1 after: pnpm --filter @gopaas-sign/e2e exec playwright install chromium)",
  );
  process.exit(0);
}

const result = spawnSync("pnpm", ["exec", "playwright", "test"], {
  cwd: process.cwd(),
  stdio: "inherit",
  shell: true,
});

process.exit(result.status ?? 1);
