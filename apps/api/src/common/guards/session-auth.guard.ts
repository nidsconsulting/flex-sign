import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { IdentityService } from '../../identity/identity.service';
import { OrgContextPayload } from '../decorators/org-context.decorator';
import {
  ALLOW_MFA_ENROLLMENT_KEY,
  ALLOW_MFA_PENDING_KEY,
} from '../decorators/mfa-policy.decorator';
import { assertRoles } from './roles.guard';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class SessionAuthGuard implements CanActivate {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<
      Request & { org?: OrgContextPayload; cookies?: Record<string, string> }
    >();
    const raw =
      request.cookies?.session ??
      (request.headers['x-session-token'] as string | undefined);
    if (!raw) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Session required',
      });
    }

    const tokenHash = createHash('sha256').update(raw).digest('hex');
    const session = await this.prisma.session.findFirst({
      where: {
        tokenHash,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      include: { user: { select: { mfaEnabled: true } } },
    });

    if (!session) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Invalid or expired session',
      });
    }

    await this.enforceMfa(context, session.userId, session.user.mfaEnabled, session.mfaVerifiedAt);

    // Contexte d'organisation : en-tête x-organization-id (doit désigner une
    // organisation dont l'utilisateur est membre actif) ou, à défaut, la plus
    // ancienne membership active. Le rôle est toujours celui de CETTE membership.
    // (Lecture inter-organisations via IdentityService : `membership` est sous RLS.)
    const orgHeader = request.headers['x-organization-id'];
    const membership =
      orgHeader !== undefined
        ? await this.membershipFromHeader(session.userId, orgHeader)
        : (await this.identity.listActiveMemberships(session.userId))[0];
    if (!membership) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'No organization context',
      });
    }

    request.org = {
      organizationId: membership.organizationId,
      userId: session.userId,
      role: membership.role,
      sessionId: session.id,
    };
    assertRoles(this.reflector, context, request.org);
    return true;
  }

  private async membershipFromHeader(
    userId: string,
    header: string | string[],
  ): Promise<{ organizationId: string; role: string }> {
    const denied = () =>
      new ForbiddenException({
        code: 'ORG_ACCESS_DENIED',
        message: 'No access to this organization',
      });
    if (typeof header !== 'string' || !UUID_RE.test(header)) throw denied();
    const membership = await this.identity.findActiveMembership(userId, header);
    if (!membership) throw denied();
    return membership;
  }

  /**
   * Politique MFA appliquée à toute route authentifiée par session :
   * - MFA active mais non vérifiée pour cette session → 403 MFA_REQUIRED
   *   (sauf routes @AllowMfaPending) ;
   * - en production, owner/admin sans MFA → 403 MFA_ENROLLMENT_REQUIRED
   *   (sauf routes @AllowMfaEnrollment).
   */
  private async enforceMfa(
    context: ExecutionContext,
    userId: string,
    mfaEnabled: boolean,
    mfaVerifiedAt: Date | null,
  ): Promise<void> {
    const targets = [context.getHandler(), context.getClass()];
    if (mfaEnabled) {
      if (mfaVerifiedAt) return;
      if (this.reflector.getAllAndOverride<boolean>(ALLOW_MFA_PENDING_KEY, targets)) {
        return;
      }
      throw new ForbiddenException({
        code: 'MFA_REQUIRED',
        message: 'MFA verification required',
      });
    }
    if (this.reflector.getAllAndOverride<boolean>(ALLOW_MFA_ENROLLMENT_KEY, targets)) {
      return;
    }
    if (await this.identity.isMfaEnrollmentRequired(userId, mfaEnabled)) {
      throw new ForbiddenException({
        code: 'MFA_ENROLLMENT_REQUIRED',
        message: 'MFA enrollment required for owners and admins',
      });
    }
  }
}
