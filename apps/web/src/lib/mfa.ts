/**
 * État MFA de la session, déduit de `GET /auth/me` :
 * - `challenge` : MFA active, code à saisir pour cette session ;
 * - `enroll` : owner/admin en production sans MFA, enrôlement obligatoire ;
 * - `ok` : accès normal.
 */
export type MfaStatus = "ok" | "challenge" | "enroll";

export function mfaStatusOf(me: unknown): MfaStatus {
  if (!me || typeof me !== "object") return "ok";
  const obj = me as Record<string, unknown>;
  if (obj.mfa_enabled === true && obj.mfa_verified !== true) return "challenge";
  if (obj.mfa_enrollment_required === true) return "enroll";
  return "ok";
}

export function mfaPath(status: MfaStatus): string {
  switch (status) {
    case "challenge":
      return "/auth/mfa";
    case "enroll":
      return "/auth/mfa/setup";
    default:
      return "/";
  }
}
