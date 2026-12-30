import type { Prisma } from '@prisma/client';

/**
 * Politique OTP de l'organisation : l'OTP par email est exigé, sauf si
 * `organization.settings.otp_required` vaut explicitement `false`.
 */
export function organizationRequiresOtp(
  settings: Prisma.JsonValue | null | undefined,
): boolean {
  if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
    return (settings as Prisma.JsonObject).otp_required !== false;
  }
  return true;
}
