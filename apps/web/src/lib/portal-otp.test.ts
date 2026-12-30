import { describe, expect, it } from "vitest";
import { GopaasSignApiError } from "@gopaas-sign/api-client";
import {
  isAlreadyDoneError,
  isOtpRequiredError,
  isRequestNotOpenError,
  otpErrorKey,
  otpRequiredOf,
  terminalStateOf,
} from "./portal-otp";

const apiError = (status: number, code: string) =>
  new GopaasSignApiError(status, { code, message: code, request_id: "r", details: {} });

describe("otpRequiredOf", () => {
  it("suit otp_required de l'échange du jeton", () => {
    expect(otpRequiredOf({ session_id: "s", otp_required: true })).toBe(true);
    expect(otpRequiredOf({ session_id: "s", otp_required: false })).toBe(false);
  });

  it("réponse sans champ : on suppose l'OTP exigé (le serveur tranche)", () => {
    expect(otpRequiredOf({ session_id: "s" })).toBe(true);
    expect(otpRequiredOf(null)).toBe(true);
  });
});

describe("isOtpRequiredError", () => {
  it("403 OTP_REQUIRED -> saisie du code", () => {
    expect(isOtpRequiredError(apiError(403, "OTP_REQUIRED"))).toBe(true);
  });

  it("autres erreurs -> non", () => {
    expect(isOtpRequiredError(apiError(403, "SIGNER_OUT_OF_ORDER"))).toBe(false);
    expect(isOtpRequiredError(new Error("réseau"))).toBe(false);
  });
});

describe("otpErrorKey", () => {
  it("traduit les codes OTP de l'API", () => {
    expect(otpErrorKey(apiError(401, "OTP_INVALID"))).toBe("otp.invalid");
    expect(otpErrorKey(apiError(400, "OTP_EXPIRED"))).toBe("otp.expired");
    expect(otpErrorKey(apiError(400, "OTP_LOCKED"))).toBe("otpLocked");
    expect(otpErrorKey(apiError(429, "RATE_LIMITED"))).toBe("errors:RATE_LIMITED");
  });

  it("erreur inconnue -> message générique", () => {
    expect(otpErrorKey(new Error("x"))).toBe("common:error.generic");
  });
});

describe("état terminal du destinataire", () => {
  it("terminalStateOf lit recipient.status de la vue", () => {
    expect(terminalStateOf({ recipient: { status: "completed" } })).toBe("completed");
    expect(terminalStateOf({ recipient: { status: "declined" } })).toBe("declined");
    expect(terminalStateOf({ recipient: { status: "viewed" } })).toBeNull();
    expect(terminalStateOf(null)).toBeNull();
  });

  it("409 RECIPIENT_ALREADY_DONE / REQUEST_NOT_OPEN reconnus", () => {
    expect(isAlreadyDoneError(apiError(409, "RECIPIENT_ALREADY_DONE"))).toBe(true);
    expect(isAlreadyDoneError(apiError(409, "REQUEST_NOT_OPEN"))).toBe(false);
    expect(isRequestNotOpenError(apiError(409, "REQUEST_NOT_OPEN"))).toBe(true);
    expect(isRequestNotOpenError(new Error("x"))).toBe(false);
  });
});
