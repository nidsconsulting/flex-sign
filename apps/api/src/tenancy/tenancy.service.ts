import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MembershipRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { IdentityService } from '../identity/identity.service';
import { QueueService } from '../queue/queue.service';
import { normalizeLocale } from '../common/utils/normalize-locale';
import { publicBaseUrl } from '../common/utils/public-base-url';

@Injectable()
export class TenancyService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(IdentityService) private readonly identity: IdentityService,
    @Inject(QueueService) private readonly queues: QueueService,
  ) {}

  async createOrganization(
    userId: string,
    name: string,
    defaultLocale?: string,
  ) {
    return this.identity.createOrganizationWithOwner({
      name,
      defaultLocale: normalizeLocale(defaultLocale),
      ownerUserId: userId,
    });
  }

  async listMemberships(userId: string) {
    return this.identity.listMembershipsWithOrganization(userId);
  }

  /**
   * Invite (ou réactive) un membre. `actorRole` : rôle de l'auteur, déjà
   * owner/admin (garde `@Roles`). Seul un owner accorde `owner` ou modifie la
   * membership d'un owner ; le dernier owner actif ne peut pas être rétrogradé.
   */
  async inviteMember(
    organizationId: string,
    email: string,
    role: MembershipRole = 'member',
    actorRole: MembershipRole,
  ) {
    const forbidden = (message: string) =>
      new ForbiddenException({ code: 'ROLE_ASSIGNMENT_FORBIDDEN', message });
    if (role === 'owner' && actorRole !== 'owner') {
      throw forbidden('Only an owner can grant the owner role');
    }
    const org = await this.prisma.withOrganization(organizationId, (tx) =>
      tx.organization.findUnique({ where: { id: organizationId } }),
    );
    if (!org) {
      throw new NotFoundException({
        code: 'ORGANIZATION_NOT_FOUND',
        message: 'Organization not found',
      });
    }

    let user = await this.prisma.user.findUnique({
      where: { email: email.toLowerCase() },
    });
    if (user) {
      const existingUserId = user.id;
      const conflict = await this.prisma.withOrganization(organizationId, async (tx) => {
        const current = await tx.membership.findUnique({
          where: { organizationId_userId: { organizationId, userId: existingUserId } },
        });
        if (current?.role !== 'owner' || current.archivedAt || role === 'owner') return null;
        if (actorRole !== 'owner') return 'forbidden' as const;
        const owners = await tx.membership.count({
          where: { organizationId, role: 'owner', archivedAt: null },
        });
        return owners <= 1 ? ('last_owner' as const) : null;
      });
      if (conflict === 'forbidden') {
        throw forbidden("Only an owner can change an owner's role");
      }
      if (conflict === 'last_owner') {
        throw new ConflictException({
          code: 'LAST_OWNER',
          message: 'The organization must keep at least one active owner',
        });
      }
    }
    if (!user) {
      user = await this.prisma.user.create({
        data: {
          email: email.toLowerCase(),
          preferredLocale: org.defaultLocale,
        },
      });
    }

    const membership = await this.prisma.withOrganization(organizationId, async (tx) =>
      tx.membership.upsert({
        where: {
          organizationId_userId: { organizationId, userId: user!.id },
        },
        create: {
          organizationId,
          userId: user!.id,
          role,
          invitedEmail: email.toLowerCase(),
        },
        update: { role, archivedAt: null, invitedEmail: email.toLowerCase() },
      }),
    );

    // Compte sans mot de passe : lien d'activation ; sinon simple notification.
    const base = publicBaseUrl();
    const link = user.passwordHash
      ? `${base}/login`
      : `${base}/activate?token=${await this.identity.issueUserToken(user.id, 'activation')}`;
    await this.queues.enqueue(
      'email',
      'member_invitation',
      {
        email: user.email,
        locale: normalizeLocale(user.preferredLocale),
        organizationName: org.name,
        link,
      },
      `member_invitation_${membership.id}_${Date.now()}`,
    );
    return membership;
  }
}
