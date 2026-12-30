import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { verifyEvidencePackage } from "@gopaas-sign/evidence-verify";
import {
  apiReq,
  isApiLive,
  passOtp,
  registerOrg,
  uploadPdf,
} from "../helpers/live-api";

describe("simulation — evidence export + verify", () => {
  it("complete → export → verifyEvidencePackage OK", async ({ skip }) => {
    if (!(await isApiLive())) skip();

    const org = await registerOrg("ev");
    const docId = await uploadPdf(org.cookie, "evidence.pdf");
    const eveEmail = `eve.${Date.now()}@example.com`;

    const created = await apiReq("/signature-requests", {
      method: "POST",
      cookie: org.cookie,
      body: JSON.stringify({
        document_id: docId,
        ordering: "parallel",
        expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
        recipients: [
          {
            name: "Eve",
            email: eveEmail,
            order_index: 1,
          },
        ],
      }),
    });
    const requestId = String(created.body.id);
    const sent = await apiReq(`/signature-requests/${requestId}/send`, {
      method: "POST",
      cookie: org.cookie,
      body: "{}",
    });
    const token = (
      sent.body.invitation_tokens as Array<{ token: string }>
    )[0]!.token;
    const session = await apiReq("/public/sessions", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
    const sessionId = String(session.body.session_id);
    const access = await passOtp(sessionId, eveEmail);
    const complete = await apiReq(`/public/sessions/${sessionId}/complete`, {
      headers: access,
      method: "POST",
      body: JSON.stringify({
        consent_text: "Je consens.",
        consent_version: "2026-11-01",
      }),
    });
    expect([200, 201]).toContain(complete.status);

    const after = await apiReq(`/signature-requests/${requestId}`, {
      cookie: org.cookie,
    });
    expect(after.body.status).toBe("completed");

    const exported = await apiReq(
      `/signature-requests/${requestId}/evidence/export`,
      {
        method: "POST",
        cookie: org.cookie,
        body: "{}",
      },
    );
    expect([200, 201]).toContain(exported.status);
    expect(exported.body.manifest_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(exported.body.public_key_pem).toContain("BEGIN PUBLIC KEY");

    const manifest = exported.body.manifest as {
      source_sha256?: string | null;
      final_sha256?: string | null;
    };
    expect(manifest.source_sha256).toBeTruthy();
    expect(manifest.final_sha256).toBeTruthy();

    const bundle = exported.body.verify_bundle as Record<string, string>;
    const dir = join(
      tmpdir(),
      `gopaas-sign-evidence-${requestId.slice(0, 8)}`,
    );
    await mkdir(join(dir, "certs"), { recursive: true });
    for (const [name, content] of Object.entries(bundle)) {
      await writeFile(join(dir, name), content, "utf8");
    }

    const result = await verifyEvidencePackage({
      packageDir: dir,
      publicKey: String(exported.body.public_key_pem),
      allowMissingSealKey: false,
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.checks.ed25519_seal).toBe(true);
    expect(result.checks.sha256_manifest).toBe(true);
  });
});
