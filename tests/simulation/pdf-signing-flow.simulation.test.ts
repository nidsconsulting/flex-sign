import { describe, expect, it } from "vitest";
import {
  apiReq,
  isApiLive,
  passOtp,
  registerOrg,
  uploadPdf,
} from "../helpers/live-api";

describe("simulation — parcours PDF signature", () => {
  it("upload → create → send → public session → complete", async ({ skip }) => {
    if (!(await isApiLive())) skip();

    const org = await registerOrg("flow");
    const docId = await uploadPdf(org.cookie, "contract.pdf");
    const aliceEmail = `alice.${Date.now()}@example.com`;

    const created = await apiReq("/signature-requests", {
      method: "POST",
      cookie: org.cookie,
      body: JSON.stringify({
        document_id: docId,
        ordering: "sequential",
        external_reference: `sim:${Date.now()}`,
        expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
        message: "Merci de signer",
        recipients: [
          {
            name: "Alice",
            email: aliceEmail,
            locale: "fr",
            order_index: 1,
          },
        ],
      }),
    });
    expect([200, 201]).toContain(created.status);
    expect(created.body.status).toBe("ready");
    const requestId = String(created.body.id);

    const sent = await apiReq(`/signature-requests/${requestId}/send`, {
      method: "POST",
      cookie: org.cookie,
      body: "{}",
    });
    expect([200, 201]).toContain(sent.status);
    expect(sent.body.status).toBe("sent");

    const tokens = sent.body.invitation_tokens as Array<{
      recipient_id: string;
      token: string;
    }>;
    expect(tokens?.length).toBe(1);
    const token = tokens[0]!.token;

    const session = await apiReq("/public/sessions", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
    expect([200, 201]).toContain(session.status);
    expect(session.body.otp_required).toBe(true);
    const sessionId = String(session.body.session_id);
    const consent = JSON.stringify({
      consent_text: "Je consens à signer électroniquement.",
      consent_version: "2026-11-01",
    });

    // Sans le code reçu par email : aucune signature possible.
    const early = await apiReq(`/public/sessions/${sessionId}/complete`, {
      method: "POST",
      body: consent,
    });
    expect(early.status).toBe(403);
    expect(early.body.code).toBe("OTP_REQUIRED");

    const access = await passOtp(sessionId, aliceEmail);

    // Le code vérifié ne profite qu'à qui présente le secret d'accès.
    const anonymous = await apiReq(`/public/sessions/${sessionId}/request`);
    expect(anonymous.status).toBe(403);
    expect(anonymous.body.code).toBe("OTP_REQUIRED");

    const view = await apiReq(`/public/sessions/${sessionId}/request`, { headers: access });
    expect(view.status).toBe(200);
    expect(view.body.request_id).toBe(requestId);

    const complete = await apiReq(`/public/sessions/${sessionId}/complete`, {
      method: "POST",
      headers: access,
      body: consent,
    });
    expect([200, 201]).toContain(complete.status);
    expect(complete.body.completed).toBe(true);

    const after = await apiReq(`/signature-requests/${requestId}`, {
      cookie: org.cookie,
    });
    expect(after.status).toBe(200);
    expect(after.body.status).toBe("completed");
  });

  it("double complete concurrent → pas d'erreur fatale / un seul completed recipient", async ({
    skip,
  }) => {
    if (!(await isApiLive())) skip();

    const org = await registerOrg("conc");
    const docId = await uploadPdf(org.cookie);
    const bobEmail = `bob.${Date.now()}@example.com`;
    const created = await apiReq("/signature-requests", {
      method: "POST",
      cookie: org.cookie,
      body: JSON.stringify({
        document_id: docId,
        ordering: "parallel",
        expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
        recipients: [
          {
            name: "Bob",
            email: bobEmail,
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
    const access = await passOtp(sessionId, bobEmail);
    const consent = {
      consent_text: "Consent",
      consent_version: "2026-11-01",
    };

    const [c1, c2] = await Promise.all([
      apiReq(`/public/sessions/${sessionId}/complete`, {
        method: "POST",
        headers: access,
        body: JSON.stringify(consent),
      }),
      apiReq(`/public/sessions/${sessionId}/complete`, {
        method: "POST",
        headers: access,
        body: JSON.stringify(consent),
      }),
    ]);

    // Au moins une réussite ; l'autre peut réussir idempotent ou échouer proprement.
    expect([c1.status, c2.status].some((s) => s < 300)).toBe(true);
    expect([c1.status, c2.status].every((s) => s < 500)).toBe(true);

    const after = await apiReq(`/signature-requests/${requestId}`, {
      cookie: org.cookie,
    });
    const recipients = after.body.recipients as Array<{ status: string }>;
    const completedCount = recipients.filter((r) => r.status === "completed")
      .length;
    expect(completedCount).toBe(1);
  });
});
