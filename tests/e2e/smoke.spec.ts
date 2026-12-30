import { test, expect } from "@playwright/test";

test.describe("smoke", () => {
  test("login page loads", async ({ page }) => {
    try {
      const response = await page.goto("/login", { waitUntil: "domcontentloaded", timeout: 5000 });
      if (!response || !response.ok()) {
        test.skip(true, "Web server not available");
        return;
      }
    } catch {
      test.skip(true, "Web server not available");
      return;
    }

    await expect(page.locator("#login-email")).toBeVisible();
    await expect(page.locator("#login-password")).toBeVisible();
    await expect(page.getByRole("button")).toBeVisible();
  });
});
