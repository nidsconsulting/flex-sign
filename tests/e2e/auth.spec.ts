import { test, expect } from "@playwright/test";

test.describe("auth", () => {
  test("login with demo account reaches dashboard", async ({ page }) => {
    const email = "mgooriah@nids.fr";
    const password = "testpassword12";

    await page.goto("/login", { waitUntil: "domcontentloaded" });
    await page.locator("#login-email").fill(email);
    await page.locator("#login-password").fill(password);

    const loginResponsePromise = page.waitForResponse(
      (r) => r.url().includes("/api/v1/auth/login") && r.request().method() === "POST",
      { timeout: 20000 },
    );
    await page.getByRole("button", { name: "Sign in" }).click();
    const res = await loginResponsePromise;
    expect(res.ok(), `login HTTP ${res.status()} ${await res.text()}`).toBeTruthy();

    await expect(page).toHaveURL(/\/(\?.*)?$/, { timeout: 15000 });
    await expect(page.getByText(/dashboard|tableau|GoPaaS Sign/i).first()).toBeVisible();
  });

  test("register new organization then lands authenticated", async ({ page }) => {
    const stamp = Date.now();
    const email = `e2e.${stamp}@nids.fr`;
    const password = "testpassword12";

    await page.goto("/register", { waitUntil: "domcontentloaded" });
    await page.locator("#register-org").fill(`Org ${stamp}`);
    await page.locator("#register-email").fill(email);
    await page.locator("#register-password").fill(password);

    const registerResponsePromise = page.waitForResponse(
      (r) => r.url().includes("/api/v1/auth/register") && r.request().method() === "POST",
      { timeout: 20000 },
    );
    await page.getByRole("button", { name: "Sign up" }).click();
    const res = await registerResponsePromise;
    expect(res.ok(), `register HTTP ${res.status()} ${await res.text()}`).toBeTruthy();

    await expect(page).toHaveURL(/\/(\?.*)?$/, { timeout: 15000 });
  });
});
