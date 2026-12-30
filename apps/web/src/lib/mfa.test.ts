import { describe, expect, it } from "vitest";
import { mfaPath, mfaStatusOf } from "./mfa";

describe("mfaStatusOf", () => {
  it("MFA active non vérifiée -> challenge", () => {
    expect(mfaStatusOf({ mfa_enabled: true, mfa_verified: false })).toBe("challenge");
  });

  it("MFA active et vérifiée -> ok", () => {
    expect(mfaStatusOf({ mfa_enabled: true, mfa_verified: true })).toBe("ok");
  });

  it("enrôlement requis -> enroll", () => {
    expect(
      mfaStatusOf({ mfa_enabled: false, mfa_verified: false, mfa_enrollment_required: true }),
    ).toBe("enroll");
  });

  it("champs absents ou réponse invalide -> ok", () => {
    expect(mfaStatusOf({ user: { id: "u", email: "a@b" } })).toBe("ok");
    expect(mfaStatusOf(null)).toBe("ok");
  });
});

describe("mfaPath", () => {
  it("donne la page de destination", () => {
    expect(mfaPath("challenge")).toBe("/auth/mfa");
    expect(mfaPath("enroll")).toBe("/auth/mfa/setup");
    expect(mfaPath("ok")).toBe("/");
  });
});
