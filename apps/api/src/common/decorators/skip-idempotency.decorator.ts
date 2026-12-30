import { SetMetadata } from '@nestjs/common';

export const SKIP_IDEMPOTENCY_KEY = 'idempotency:skip';
export const IDEMPOTENCY_OMIT_KEY = 'idempotency:omit';

/**
 * Exclut une route du cache d'idempotence : sa réponse n'est ni stockée ni
 * rejouée (ex. secrets MFA, vérifications de code qui doivent s'exécuter).
 */
export const SkipIdempotency = () => SetMetadata(SKIP_IDEMPOTENCY_KEY, true);

/**
 * Champs de premier niveau retirés de la réponse avant sa mise en cache
 * d'idempotence (secrets rendus une seule fois) : le premier appel les reçoit,
 * un rejeu avec la même clé renvoie la réponse sans eux.
 */
export const IdempotencyOmit = (fields: string[]) =>
  SetMetadata(IDEMPOTENCY_OMIT_KEY, fields);
