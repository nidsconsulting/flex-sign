import { randomUUID } from "node:crypto";
import { test, expect, type APIRequestContext } from "@playwright/test";

/**
 * Portail signataire : lien -> code reçu par email (OTP) -> document affiché -> consentement ->
 * signature. Demande créée par l'API (via le proxy du serveur web), code lu
 * dans Mailpit (worker requis). Ignoré si l'API ou Mailpit ne répond pas.
 */

const MAILPIT = process.env.MAILPIT_URL ?? "http://127.0.0.1:8025";

const PDF = Buffer.from(
  [
    "%PDF-1.4",
    "1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj",
    "2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj",
    "3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>endobj",
    "xref",
    "0 4",
    "0000000000 65535 f ",
    "0000000009 00000 n ",
    "0000000058 00000 n ",
    "0000000115 00000 n ",
    "trailer<< /Size 4 /Root 1 0 R >>",
    "startxref",
    "190",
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

async function post(request: APIRequestContext, path: string, data: unknown, cookie?: string) {
  const res = await request.post(`/api/v1${path}`, {
    data,
    headers: { "Idempotency-Key": randomUUID(), ...(cookie ? { cookie } : {}) },
  });
  expect(res.ok(), `${path} HTTP ${res.status()} ${await res.text()}`).toBeTruthy();
  return res;
}

async function otpFromMailpit(request: APIRequestContext, email: string): Promise<string> {
  const query = encodeURIComponent(`to:"${email}" subject:"verification code"`);
  for (let i = 0; i < 60; i++) {
    const res = await request.get(`${MAILPIT}/api/v1/search?query=${query}&limit=1`);
    const snippet = ((await res.json()) as { messages?: Array<{ Snippet?: string }> }).messages?.[0]
      ?.Snippet;
    const code = /\b(\d{6})\b/.exec(snippet ?? "")?.[1];
    if (code) return code;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no OTP email for ${email}`);
}

test.describe("portail signataire", () => {
  test("lien -> OTP par email -> consentement -> signature", async ({ page, request }) => {
    test.skip(
      !(await reachable(request, "/api/v1/health")) ||
        !(await reachable(request, `${MAILPIT}/api/v1/info`)),
      "API ou Mailpit indisponible",
    );

    const stamp = `${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
    const register = await post(request, "/auth/register", {
      email: `e2e.portal.${stamp}@nids.fr`,
      password: "testpassword12",
      organization_name: `Org portail ${stamp}`,
    });
    const cookie = /session=[^;]+/.exec(register.headers()["set-cookie"] ?? "")?.[0];
    expect(cookie).toBeTruthy();

    const upload = await request.post("/api/v1/documents", {
      multipart: { file: { name: "contrat.pdf", mimeType: "application/pdf", buffer: PDF } },
      headers: { "Idempotency-Key": randomUUID(), cookie: cookie! },
    });
    expect(upload.ok(), `upload HTTP ${upload.status()}`).toBeTruthy();
    const documentId = ((await upload.json()) as { id: string }).id;

    const signerEmail = `signer.${stamp}@example.com`;
    const created = await post(
      request,
      "/signature-requests",
      {
        document_id: documentId,
        ordering: "parallel",
        expires_at: new Date(Date.now() + 86400000).toISOString(),
        recipients: [{ name: "Signataire", email: signerEmail, locale: "en", order_index: 1 }],
      },
      cookie,
    );
    const requestId = ((await created.json()) as { id: string }).id;
    const sent = await post(request, `/signature-requests/${requestId}/send`, {}, cookie);
    const token = ((await sent.json()) as { invitation_tokens: Array<{ token: string }> })
      .invitation_tokens[0]!.token;

    await page.goto(`/sign/${token}`, { waitUntil: "domcontentloaded" });

    // Étape OTP : rien du document avant le code.
    await expect(page.getByRole("heading", { name: "Verification" })).toBeVisible();
    await expect(page.locator("#consent-accept")).toHaveCount(0);

    await page.getByRole("button", { name: "Send a code" }).click();
    await expect(page.getByText("Code sent.")).toBeVisible();

    // Code faux : message traduit, toujours sur l'étape OTP.
    const code = await otpFromMailpit(request, signerEmail);
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, "0");
    await page.locator("#otp-code").fill(wrong);
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page.getByRole("alert")).toHaveText("Incorrect code.");

    await page.locator("#otp-code").fill(code);
    await page.getByRole("button", { name: "Verify" }).click();

    // Le document à signer est affiché (pdf.js) et téléchargeable.
    await expect(page.getByRole("img", { name: "Document page 1" })).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByRole("link", { name: "Download PDF" })).toHaveAttribute(
      "href",
      /^blob:/,
    );

    // Signature : tracé, consentement, terminer.
    const pad = page.locator("#signature-pad");
    await expect(pad).toBeVisible();
    // Le document affiché au-dessus repousse le pavé hors de la fenêtre.
    await pad.scrollIntoViewIfNeeded();
    const box = (await pad.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 60, { steps: 8 });
    await page.mouse.up();
    await page.locator("#consent-accept").check();
    await page.getByRole("button", { name: "Complete" }).click();
    await expect(page.getByRole("heading", { name: "Signature recorded" })).toBeVisible({
      timeout: 20000,
    });
  });
});
