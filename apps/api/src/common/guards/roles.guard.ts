import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY, RolesRule } from '../decorators/roles.decorator';
import { OrgContextPayload } from '../decorators/org-context.decorator';

/**
 * Applique la règle `@Roles(...)` de la route au contexte résolu (rôle de la
 * membership désignée par `x-organization-id`, ou clé API). Appelée par les
 * gardes d'authentification une fois `request.org` posé.
 */
export function assertRoles(
  reflector: Reflector,
  context: ExecutionContext,
  org: OrgContextPayload,
): void {
  const rule = reflector.getAllAndOverride<RolesRule | undefined>(ROLES_KEY, [
    context.getHandler(),
    context.getClass(),
  ]);
  if (!rule) return;
  if (org.apiCredentialId) {
    if (rule.apiKey) return;
    throw new ForbiddenException({
      code: 'API_KEY_NOT_ALLOWED',
      message: 'This operation requires a user session',
    });
  }
  if (org.role && (rule.roles as readonly string[]).includes(org.role)) return;
  throw new ForbiddenException({
    code: 'INSUFFICIENT_ROLE',
    message: 'Your role does not allow this operation',
    details: { required: rule.roles, role: org.role ?? null },
  });
}
