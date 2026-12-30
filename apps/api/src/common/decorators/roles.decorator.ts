import { SetMetadata } from '@nestjs/common';
import type { MembershipRole } from '@prisma/client';

export const ROLES_KEY = 'auth:roles';

export interface RolesRule {
  /** Rôles de membership (session) autorisés sur la route. */
  roles: readonly MembershipRole[];
  /** Une clé API `gsk_…` (sans rôle) est-elle admise ? */
  apiKey: boolean;
}

/** Écriture courante (demandes, documents, modèles) : tout sauf `viewer`. */
export const WRITER_ROLES: readonly MembershipRole[] = ['owner', 'admin', 'member'];
/** Administration de l'organisation (membres, points d'accès webhook). */
export const ADMIN_ROLES: readonly MembershipRole[] = ['owner', 'admin'];

/**
 * Autorisation par rôle, appliquée par les gardes d'authentification
 * (SessionAuthGuard / ApiKeyAuthGuard, donc aussi CombinedAuthGuard) juste
 * après la résolution du contexte d'organisation : l'ordre des décorateurs
 * n'a pas d'importance. Une route sans `@Roles` reste ouverte à tout membre
 * authentifié (lecture). Refus : `403 INSUFFICIENT_ROLE` (session) ou
 * `403 API_KEY_NOT_ALLOWED` (clé API sur une route réservée aux sessions).
 */
export const Roles = (
  roles: readonly MembershipRole[],
  options: { apiKey?: boolean } = {},
) => SetMetadata(ROLES_KEY, { roles, apiKey: options.apiKey ?? true } satisfies RolesRule);
