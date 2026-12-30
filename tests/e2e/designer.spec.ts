import { test, expect, type APIRequestContext } from "@playwright/test";

/**
 * Designer de modèles : création (nom + PDF) -> rendu du vrai PDF -> champ
 * déposé par glisser-déposer -> publication -> champs relus après rechargement
 * et présents dans l'API. Ignoré si l'API ne répond pas.
 */

const PDF = Buffer.from(
  [
    "%PDF-1.4",
    "1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj",
    "2 0 obj<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>endobj",
    "3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>endobj",
    "4 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>endobj",
    "xref",
    "0 5",
    "0000000000 65535 f ",
    "0000000009 00000 n ",
    "0000000058 00000 n ",
    "0000000121 00000 n ",
    "0000000190 00000 n ",
    "trailer<< /Size 5 /Root 1 0 R >>",
    "startxref",
    "259",
    "%%EOF",
    "",
  ].join("\n"),
);

async function reachable(request: APIRequestContext, url: string): Promise<boolean> {
  try {
    return (await request.get(url, { timeout: 5000 })).ok();
  } catch {
    return false;
  }
}

interface TemplateDto {
  id: string;
  name: string;
  currentVersion: number;
  versions: Array<{
    version: number;
    fields: Array<{ page: number; type: string; roleKey: string; x: number; y: number }>;
  }>;
}

test.describe("designer de modèles", () => {
  // Une page PDF entière (792 pt) doit tenir à l'écran pour viser son bas.
  test.use({ viewport: { width: 1600, height: 1200 } });

  test("créer un modèle, placer une signature, publier", async ({ page }) => {
    test.skip(!(await reachable(page.request, "/api/v1/health")), "API indisponible");

    // Compte de test : le cookie de session est posé dans le navigateur.
    const stamp = `${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
    const register = await page.request.post("/api/v1/auth/register", {
      data: {
        email: `e2e.designer.${stamp}@nids.fr`,
        password: "testpassword12",
        organization_name: `Org designer ${stamp}`,
      },
    });
    expect(register.ok(), await register.text()).toBeTruthy();

    // 1. Création du modèle avec son PDF -> ouverture du designer.
    await page.goto("/templates");
    await page.locator("#template-name").fill(`Devis ${stamp}`);
    await page.locator("#template-file").setInputFiles({
      name: "devis.pdf",
      mimeType: "application/pdf",
      buffer: PDF,
    });
    await page.locator("form button[type=submit]").click();
    await expect(page).toHaveURL(/\/templates\/[0-9a-f-]+\/designer\?document=/);
    const templateId = /\/templates\/([0-9a-f-]+)\/designer/.exec(page.url())![1];

    // 2. Le vrai PDF est rendu : deux pages.
    const pages = page.locator(".gs-pdf-page");
    await expect(pages).toHaveCount(2);
    const page2 = pages.nth(1);
    await expect(page2.locator("canvas")).toBeVisible();

    // 3. Glisser une signature en bas à droite de la page 2.
    await page2.scrollIntoViewIfNeeded();
    const box = (await page2.boundingBox())!;
    await page
      .locator(".gs-tool-list button")
      .first()
      .dragTo(page2, { targetPosition: { x: box.width * 0.75, y: box.height * 0.85 } });
    const field = page2.locator(".gs-field-box");
    await expect(field).toHaveCount(1);

    // 4. Attribution au signataire 2.
    await page.locator("#field-role").selectOption("signer_2");

    // 5. Ajout au clic (sans glisser) sur la page du champ sélectionné, puis
    //    déplacement au clavier.
    await page.locator(".gs-tool-list button").nth(4).click(); // Date
    await expect(field).toHaveCount(2);
    const date = page2.locator(".gs-field-box[data-selected=true]");
    const before = (await date.boundingBox())!;
    await date.focus();
    for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowLeft");
    await expect.poll(async () => (await date.boundingBox())!.x).toBeLessThan(before.x);

    // 6. Publication (confirmation acceptée).
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: /publier|publish/i }).click();
    await expect(page.getByRole("status")).toContainText("1");

    // 7. L'API a enregistré les champs, à la bonne place.
    const tpl = (await (await page.request.get(`/api/v1/templates/${templateId}`)).json()) as TemplateDto;
    expect(tpl.currentVersion).toBe(1);
    const fields = tpl.versions[0].fields;
    expect(fields).toHaveLength(2);
    const sig = fields.find((f) => f.type === "signature")!;
    expect(sig).toMatchObject({ page: 2, roleKey: "signer_2" });
    expect(sig.x).toBeGreaterThan(0.5);
    expect(sig.y).toBeGreaterThan(0.7);
    expect(fields.find((f) => f.type === "date")).toMatchObject({ page: 2, roleKey: "signer" });

    // 8. Rechargement : le designer réaffiche la version publiée.
    await page.goto(`/templates/${templateId}/designer`);
    await expect(page.locator(".gs-pdf-page").nth(1).locator(".gs-field-box")).toHaveCount(2);
    await expect(page.getByRole("button", { name: /publier|publish/i })).toBeDisabled();
  });
});
