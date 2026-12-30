import { expect, test } from "@playwright/test";

/**
 * Smoke accessibilité basique (rôles / labels / focus) — pas un audit axe complet.
 */
test.describe("a11y smoke", () => {
  test("login page has labelled controls and primary action", async ({
    page,
  }) => {
    await page.goto("/login");
    await expect(page.getByLabel(/email/i).or(page.locator('input[type="email"]'))).toBeVisible();
    await expect(
      page.getByLabel(/password/i).or(page.locator('input[type="password"]')),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /sign in|connexion|se connecter/i }),
    ).toBeVisible();
  });

  test("register page exposes form landmarks", async ({ page }) => {
    // Inscription fermée (défaut en production) : la page l'annonce par une
    // alerte et renvoie vers la connexion, sans formulaire.
    const options = await page.request.get("/api/v1/auth/options");
    const signupEnabled =
      options.ok() && (await options.json()).signup_enabled === true;
    await page.goto("/register");
    if (!signupEnabled) {
      await expect(page.getByRole("alert")).toBeVisible();
      await expect(page.locator('a[href="/login"]')).toBeVisible();
      return;
    }
    const email = page.getByLabel(/email/i).or(page.locator('input[type="email"]'));
    await expect(email).toBeVisible();
    await expect(
      page.getByRole("button", { name: /sign up|créer|register|inscription/i }),
    ).toBeVisible();
  });
});
