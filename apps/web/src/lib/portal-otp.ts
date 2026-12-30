import { GopaasSignApiError } from "@gopaas-sign/api-client";

/**
 * Portail signataire : vérification par code reçu par email (OTP).
 * Le serveur reste la référence : `otp_required` à l'échange du jeton, puis
 * `403 OTP_REQUIRED` sur toute action tant que le code n'est pas vérifié.
 */

/** `otp_required` de `POST /public/sessions` ; absent ou illisible : exigé. */
export function otpRequiredOf(session: unknown): boolean {
  if (!session || typeof session !== "object") return true;
  return (session as Record<string, unknown>).otp_required !== false;
}

export function isOtpRequiredError(err: unknown): boolean {
  return err instanceof GopaasSignApiError && err.status === 403 && err.body.code === "OTP_REQUIRED";
}

/**
 * État terminal du destinataire dans la vue (`recipient.status`) : le portail
 * affiche alors « déjà signé » / « déjà refusé » au lieu de l'interface de signature.
 */
export function terminalStateOf(view: unknown): "completed" | "declined" | null {
  const status = (view as { recipient?: { status?: unknown } } | null | undefined)?.recipient
    ?.status;
  return status === "completed" || status === "declined" ? status : null;
}

/** `409 RECIPIENT_ALREADY_DONE` : le signataire a déjà terminé. */
export function isAlreadyDoneError(err: unknown): boolean {
  return (
    err instanceof GopaasSignApiError &&
    err.status === 409 &&
    err.body.code === "RECIPIENT_ALREADY_DONE"
  );
}

/** `409 REQUEST_NOT_OPEN` : la demande n'accepte plus de signature. */
export function isRequestNotOpenError(err: unknown): boolean {
  return (
    err instanceof GopaasSignApiError && err.status === 409 && err.body.code === "REQUEST_NOT_OPEN"
  );
}

/** Clé i18n (namespace `signing` par défaut) du message à afficher. */
export function otpErrorKey(err: unknown): string {
  const code = err instanceof GopaasSignApiError ? err.body.code : undefined;
  switch (code) {
    case "OTP_INVALID":
      return "otp.invalid";
    case "OTP_EXPIRED":
      return "otp.expired";
    case "OTP_LOCKED":
      return "otpLocked";
    case "RATE_LIMITED":
      return "errors:RATE_LIMITED";
    default:
      return "common:error.generic";
  }
}
