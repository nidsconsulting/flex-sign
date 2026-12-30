import { describe, expect, it } from "vitest";
import {
  apiReq,
  isApiLive,
  passOtp,
  registerOrg,
  uploadPdf,
} from "../helpers/live-api";

describe("simulation — ordre séquentiel multi-signataires", () => {
  it("le 2e signataire est bloqué tant que le 1er n'a pas terminé", async ({
    skip,
  }) => {
    if (!(await isApiLive())) skip();

    const org = await registerOrg("seq");
    const docId = await uploadPdf(org.cookie, "seq.pdf");
    const stamp = Date.now();

    const created = await apiReq("/signature-requests", {
      method: "POST",
      cookie: org.cookie,
      body: JSON.stringify({
        document_id: docId,
        ordering: "sequential",
        expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
        recipients: [
          {
            name: "First",
            email: `first.${stamp}@example.com`,
            order_index: 1,
            role_key: "signer",
          },
          {
            name: "Second",
            email: `second.${stamp}@example.com`,
            order_index: 2,
            role_key: "signer",
          },
        ],
      }),
    });
    expect([200, 201]).toContain(created.status);
    const requestId = String(created.body.id);

    const sent = await apiReq(`/signature-requests/${requestId}/send`, {
      method: "POST",
      cookie: org.cookie,
      body: "{}",
    });
    expect([200, 201]).toContain(sent.status);

    const tokens = sent.body.invitation_tokens as Array<{
      recipient_id: string;
      token: string;
    }>;
    expect(tokens.length).toBe(2);

    const recipients = sent.body.recipients as Array<{
      id: string;
      order_index?: number;
      orderIndex?: number;
    }>;
    const orderOf = (r: { order_index?: number; orderIndex?: number }) =>
      r.order_index ?? r.orderIndex ?? -1;
    const firstId = recipients.find((r) => orderOf(r) === 1)!.id;
    const secondId = recipients.find((r) => orderOf(r) === 2)!.id;
    const firstToken = tokens.find((t) => t.recipient_id === firstId)!.token;
    const secondToken = tokens.find((t) => t.recipient_id === secondId)!.token;

    const secondSession = await apiReq("/public/sessions", {
      method: "POST",
      body: JSON.stringify({ token: secondToken }),
    });
    expect([200, 201]).toContain(secondSession.status);
    const secondSessionId = String(secondSession.body.session_id);

    const blocked = await apiReq(`/public/sessions/${secondSessionId}/request`);
    expect(blocked.status).toBe(403);
    expect(String(blocked.body.code)).toBe("SIGNER_OUT_OF_ORDER");

    const firstSession = await apiReq("/public/sessions", {
      method: "POST",
      body: JSON.stringify({ token: firstToken }),
    });
    const firstSessionId = String(firstSession.body.session_id);
    const access1 = await passOtp(firstSessionId, `first.${stamp}@example.com`);
    const view1 = await apiReq(`/public/sessions/${firstSessionId}/request`, {
      headers: access1,
    });
    expect(view1.status).toBe(200);

    const complete1 = await apiReq(`/public/sessions/${firstSessionId}/complete`, {
      method: "POST",
      headers: access1,
      body: JSON.stringify({
        consent_text: "Consent first",
        consent_version: "2026-11-01",
      }),
    });
    expect([200, 201]).toContain(complete1.status);

    // À son tour, le 2e signataire passe l'OTP sur sa session déjà ouverte.
    const access2 = await passOtp(secondSessionId, `second.${stamp}@example.com`);
    const view2 = await apiReq(`/public/sessions/${secondSessionId}/request`, {
      headers: access2,
    });
    expect(view2.status).toBe(200);

    const complete2 = await apiReq(
      `/public/sessions/${secondSessionId}/complete`,
      {
        method: "POST",
        headers: access2,
        body: JSON.stringify({
          consent_text: "Consent second",
          consent_version: "2026-11-01",
        }),
      },
    );
    expect([200, 201]).toContain(complete2.status);

    const after = await apiReq(`/signature-requests/${requestId}`, {
      cookie: org.cookie,
    });
    expect(after.status).toBe(200);
    expect(after.body.status).toBe("completed");
    const statuses = (after.body.recipients as Array<{ status: string }>).map(
      (r) => r.status,
    );
    expect(statuses.every((s) => s === "completed")).toBe(true);
  });
});
