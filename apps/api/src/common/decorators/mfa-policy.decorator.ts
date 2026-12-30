import { SetMetadata } from '@nestjs/common';

export const ALLOW_MFA_PENDING_KEY = 'auth:allowMfaPending';
export const ALLOW_MFA_ENROLLMENT_KEY = 'auth:allowMfaEnrollment';

/**
 * Route accessible à une session dont l'utilisateur a la MFA active mais
 * dont le second facteur n'a pas encore été vérifié (sinon 403 MFA_REQUIRED).
 */
export const AllowMfaPending = () => SetMetadata(ALLOW_MFA_PENDING_KEY, true);

/**
 * Route accessible, en production, à un owner/admin qui n'a pas encore
 * enrôlé la MFA (sinon 403 MFA_ENROLLMENT_REQUIRED).
 */
export const AllowMfaEnrollment = () =>
  SetMetadata(ALLOW_MFA_ENROLLMENT_KEY, true);
