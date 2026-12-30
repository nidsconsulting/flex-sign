import { describe, expect, it } from "vitest";
import { apiReq, isApiLive, sessionCookie } from "../helpers/live-api";

describe("simulation — parcours signature API", () => {
  it("register → me → memberships", async ({ skip }) => {
    if (!(await isApiLive())) skip();

    const stamp = Date.now();
    const email = `sim.${stamp}@nids.fr`;
    const password = "testpassword12";

    const reg = await apiReq("/auth/register", {
      method: "POST",
      body: JSON.stringify({
        email,
        password,
        organization_name: `Sim Org ${stamp}`,
      }),
    });
    expect([200, 201]).toContain(reg.status);
    expect((reg.body.user as { email: string }).email).toBe(email);
    const cookie = sessionCookie(reg.setCookie);
    expect(cookie).toBeTruthy();

    const me = await apiReq("/auth/me", { cookie });
    expect(me.status).toBe(200);
    expect((me.body.user as { email: string }).email).toBe(email);
    expect(Array.isArray(me.body.organizations)).toBe(true);
    expect((me.body.organizations as unknown[]).length).toBeGreaterThan(0);

    const memberships = await apiReq("/organizations/memberships", { cookie });
    expect(memberships.status).toBe(200);
  });

  it("login demo account and list templates", async ({ skip }) => {
    if (!(await isApiLive())) skip();

    const login = await apiReq("/auth/login", {
      method: "POST",
      body: JSON.stringify({
        email: "mgooriah@nids.fr",
        password: "testpassword12",
      }),
    });
    expect([200, 201]).toContain(login.status);
    const cookie = sessionCookie(login.setCookie);
    expect(cookie).toBeTruthy();

    const templates = await apiReq("/templates", { cookie });
    expect([200, 201]).toContain(templates.status);
  });
});
