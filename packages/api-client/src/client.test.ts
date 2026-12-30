import { describe, expect, it, vi } from "vitest";
import { GopaasSignClient } from "./index.js";

describe("GopaasSignClient", () => {
  it("uses relative /api/v1 paths when baseUrl is empty", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new GopaasSignClient({ baseUrl: "", fetch: fetchMock as never });
    await client.login({ email: "a@b.c", password: "x".repeat(12) });
    expect(fetchMock).toHaveBeenCalled();
    const [url] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("/api/v1/auth/login");
  });

  it("portail : envoie le secret d'accès dans X-Signing-Access", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ completed: true }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const client = new GopaasSignClient({ baseUrl: "", fetch: fetchMock as never });
    await client.completePublicSession("sid", { consent_text: "x", consent_version: "v" }, {
      signingAccess: "secret-abc",
    });
    await client.getPublicRequest("sid");
    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    expect((calls[0]![1].headers as Record<string, string>)["X-Signing-Access"]).toBe(
      "secret-abc",
    );
    expect((calls[1]![1].headers as Record<string, string>)["X-Signing-Access"]).toBeUndefined();
  });

  it("portail : document PDF en Blob, avec X-Signing-Access", async () => {
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const fetchMock = vi.fn(async () =>
      new Response(pdf, { status: 200, headers: { "Content-Type": "application/pdf" } }),
    );
    const client = new GopaasSignClient({ baseUrl: "", fetch: fetchMock as never });
    const blob = await client.getPublicDocument("sid", { signingAccess: "secret-abc" });
    expect(blob).toBeInstanceOf(Blob);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(pdf);
    const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/public/sessions/sid/document");
    const headers = init.headers as Record<string, string>;
    expect(headers["X-Signing-Access"]).toBe("secret-abc");
    expect(headers.Accept).toBe("application/pdf");
  });

  it("does not throw Illegal invocation with default fetch binding", () => {
    const client = new GopaasSignClient({ baseUrl: "http://127.0.0.1:3000" });
    expect(client).toBeTruthy();
  });
});
