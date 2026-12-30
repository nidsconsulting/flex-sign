import { describe, expect, it } from "vitest";
import {
  apiReq,
  isApiLive,
  registerOrg,
  uploadPdf,
} from "../helpers/live-api";

describe("IDOR / cross-tenant API", () => {
  it("org B cannot read org A document (404)", async ({ skip }) => {
    if (!(await isApiLive())) skip();

    const a = await registerOrg("idor.a");
    const b = await registerOrg("idor.b");
    const docId = await uploadPdf(a.cookie, "secret-a.pdf");

    const asOwner = await apiReq(`/documents/${docId}`, { cookie: a.cookie });
    expect(asOwner.status).toBe(200);
    expect(asOwner.body.id).toBe(docId);

    const asOther = await apiReq(`/documents/${docId}`, { cookie: b.cookie });
    expect(asOther.status).toBe(404);
    expect(asOther.body.code).toBe("DOCUMENT_NOT_FOUND");
  });

  it("org B cannot read org A signature request (404)", async ({ skip }) => {
    if (!(await isApiLive())) skip();

    const a = await registerOrg("idor.req.a");
    const b = await registerOrg("idor.req.b");
    const docId = await uploadPdf(a.cookie);

    const created = await apiReq("/signature-requests", {
      method: "POST",
      cookie: a.cookie,
      body: JSON.stringify({
        document_id: docId,
        ordering: "parallel",
        expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
        message: "IDOR test",
        recipients: [
          {
            name: "Signer",
            email: `signer.${Date.now()}@example.com`,
            order_index: 1,
          },
        ],
      }),
    });
    expect([200, 201]).toContain(created.status);
    const requestId = String(created.body.id);

    const asOwner = await apiReq(`/signature-requests/${requestId}`, {
      cookie: a.cookie,
    });
    expect(asOwner.status).toBe(200);

    const asOther = await apiReq(`/signature-requests/${requestId}`, {
      cookie: b.cookie,
    });
    expect(asOther.status).toBe(404);
    expect(asOther.body.code).toBe("REQUEST_NOT_FOUND");
  });
});
