import { describe, expect, it, vi } from "vitest";
import { GopaasSignApiError } from "@gopaas-sign/api-client";
import { fetchPortalDocument } from "./portal-document";

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);

describe("fetchPortalDocument", () => {
  it("charge le PDF avec le secret d'accès : octets pour pdf.js + URL blob pour le téléchargement", async () => {
    const getPublicDocument = vi.fn(async () => new Blob([PDF], { type: "application/pdf" }));
    const doc = await fetchPortalDocument({ getPublicDocument }, "sid", "secret-abc");
    expect(getPublicDocument).toHaveBeenCalledWith("sid", { signingAccess: "secret-abc" });
    expect(new Uint8Array(doc.bytes)).toEqual(PDF);
    expect(doc.url).toMatch(/^blob:/);
    doc.revoke();
  });

  it("propage 403 OTP_REQUIRED (le portail redemande un code)", async () => {
    const err = new GopaasSignApiError(403, {
      code: "OTP_REQUIRED",
      message: "x",
      request_id: "r",
      details: {},
    });
    const getPublicDocument = vi.fn(async () => {
      throw err;
    });
    await expect(fetchPortalDocument({ getPublicDocument }, "sid", undefined)).rejects.toBe(err);
  });
});
