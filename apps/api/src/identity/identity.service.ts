import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import { authenticator } from 'otplib';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { loadDataKey, openSecret, sealSecret } from '@gopaas-sign/server-runtime';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { normalizeLocale } from '../common/utils/normalize-locale';
import { publicBaseUrl } from '../common/utils/public-base-url';

export type UserTokenPurpose = 'activation' | 'password_reset';

const TOKEN_TTL_MS: Record<UserTokenPurpose, number> = {
  activation: 7 * 24 * 60 * 60 * 1000,
  password_reset: 60 * 60 * 1000,
};

const hashToken = (raw: string) => createHash('sha256').update(raw).digest('hex');

/** Préfixe des secrets chiffrés par `sealSecret` (sans préfixe : valeur héritée en clair). */
const SEALED_PREFIX = 'v1:';

@Injectable()
export class IdentityService {
  private readonly logger = new Logger(IdentityService.name);

  constructor(
    private readonly prisma: PrismaService,
    // Optionnel : le CLI de bootstrap n'a pas Redis ; seules les routes qui
    // envoient un email en ont besoin.
    @Optional() @Inject(QueueService) private readonly queues?: QueueService,
  ) {}

  /**
   * Émet un jeton à usage unique (32 octets base64url ; seul son SHA-256 est
   * stocké). Les jetons précédents non utilisés du même type sont invalidés.
   * Retourne le jeton brut : à ne jamais journaliser.
   */
  async issueUserToken(userId: string, purpose: UserTokenPurpose): Promise<string> {
    const raw = randomBytes(32).toString('base64url');
    await this.prisma.$transaction([
      this.prisma.userToken.deleteMany({ where: { userId, purpose, usedAt: null } }),
      this.prisma.userToken.create({
        data: {
          userId,
          purpose,
          tokenHash: hashToken(raw),
          expiresAt: new Date(Date.now() + TOKEN_TTL_MS[purpose]),
        },
      }),
    ]);
    return raw;
  }

  async issueActivationLink(userId: string): Promise<string> {
    const raw = await this.issueUserToken(userId, 'activation');
    return `${publicBaseUrl()}/activate?token=${raw}`;
  }

  /** Crée un propriétaire sans mot de passe (activé plus tard par lien). */
  async provisionOrganization(input: {
    email: string;
    preferredLocale?: string;
    organizationName: string;
  }) {
    const locale = normalizeLocale(input.preferredLocale);
    const user = await this.prisma.user.create({
      data: { email: input.email.toLowerCase(), preferredLocale: locale },
    });
    const org = await this.createOrganizationWithOwner({
      name: input.organizationName,
      defaultLocale: locale,
      ownerUserId: user.id,
    });
    return { userId: user.id, organizationId: org.id, email: user.email };
  }

  /**
   * Crée une organisation et la membership `owner` de son créateur.
   *
   * `organization` et `membership` sont sous FORCE RLS : l'identifiant est
   * généré ici et l'insertion s'exécute dans le contexte de cette nouvelle
   * organisation, ce qui satisfait les policies sans fonction SECURITY DEFINER.
   */
  async createOrganizationWithOwner(input: {
    name: string;
    defaultLocale: string;
    ownerUserId: string;
  }) {
    const id = randomUUID();
    return this.prisma.withOrganization(id, (tx) =>
      tx.organization.create({
        data: {
          id,
          name: input.name,
          defaultLocale: input.defaultLocale,
          memberships: { create: { userId: input.ownerUserId, role: 'owner' } },
        },
      }),
    );
  }

  private async consumeToken(
    rawToken: string,
    purpose: UserTokenPurpose,
    newPassword: string,
  ): Promise<{ accepted: true }> {
    if (!newPassword || newPassword.length < 12) {
      throw new BadRequestException({
        code: 'PASSWORD_TOO_SHORT',
        message: 'Password must be at least 12 characters',
      });
    }
    const invalid = () =>
      new BadRequestException({
        code: 'INVALID_TOKEN',
        message: 'Invalid or expired token',
      });
    const tokenHash = hashToken(rawToken ?? '');
    const row = await this.prisma.userToken.findUnique({ where: { tokenHash } });
    if (!row || row.purpose !== purpose || row.usedAt || row.expiresAt <= new Date()) {
      throw invalid();
    }
    const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      // Consommation atomique : un seul appel concurrent peut réussir.
      const claimed = await tx.userToken.updateMany({
        where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claimed.count !== 1) throw invalid();
      if (purpose === 'activation') {
        // Un compte déjà doté d'un mot de passe ne s'active plus par lien.
        const owner = await tx.user.findUniqueOrThrow({
          where: { id: row.userId },
          select: { passwordHash: true },
        });
        if (owner.passwordHash) throw invalid();
      }
      // Définir un mot de passe invalide tous les autres jetons non utilisés.
      await tx.userToken.deleteMany({
        where: { userId: row.userId, usedAt: null, id: { not: row.id } },
      });
      await tx.user.update({ where: { id: row.userId }, data: { passwordHash } });
      await tx.session.updateMany({
        where: { userId: row.userId, revokedAt: null },
        data: { revokedAt: now },
      });
    });
    return { accepted: true };
  }

  activateAccount(token: string, password: string) {
    return this.consumeToken(token, 'activation', password);
  }

  async register(input: {
    email: string;
    password: string;
    preferredLocale?: string;
    organizationName?: string;
  }) {
    if (!input.password || input.password.length < 12) {
      throw new BadRequestException({
        code: 'PASSWORD_TOO_SHORT',
        message: 'Password must be at least 12 characters',
      });
    }
    const passwordHash = await argon2.hash(input.password, {
      type: argon2.argon2id,
    });
    const locale = normalizeLocale(input.preferredLocale);

    const user = await this.prisma.user.create({
      data: {
        email: input.email.toLowerCase(),
        passwordHash,
        preferredLocale: locale,
      },
    });

    let organizationId: string | undefined;
    if (input.organizationName) {
      const org = await this.createOrganizationWithOwner({
        name: input.organizationName,
        defaultLocale: locale,
        ownerUserId: user.id,
      });
      organizationId = org.id;
    }

    return { userId: user.id, organizationId, email: user.email };
  }

  async getSessionUser(userId: string, sessionId?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        preferredLocale: true,
        mfaEnabled: true,
      },
    });
    if (!user) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'User not found',
      });
    }
    const session = sessionId
      ? await this.prisma.session.findUnique({
          where: { id: sessionId },
          select: { mfaVerifiedAt: true },
        })
      : null;
    const memberships = await this.listMembershipsWithOrganization(user.id);
    return {
      mfa_enabled: user.mfaEnabled,
      mfa_verified: Boolean(session?.mfaVerifiedAt),
      mfa_enrollment_required: await this.isMfaEnrollmentRequired(
        user.id,
        user.mfaEnabled,
      ),
      user: {
        id: user.id,
        email: user.email,
        preferred_locale: user.preferredLocale,
      },
      organizations: memberships.map((m) => ({
        id: m.organization.id,
        name: m.organization.name,
        role: m.role,
      })),
    };
  }

  async login(
    email: string,
    password: string,
    meta?: { userAgent?: string; ip?: string },
  ) {
    const user = await this.prisma.user.findUnique({
      where: { email: email.toLowerCase() },
    });
    if (!user?.passwordHash) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid credentials',
      });
    }
    const ok = await argon2.verify(user.passwordHash, password);
    if (!ok) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid credentials',
      });
    }

    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await this.prisma.session.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt,
        userAgent: meta?.userAgent?.slice(0, 255),
        ipHash: meta?.ip
          ? createHash('sha256').update(meta.ip).digest('hex').slice(0, 32)
          : null,
      },
    });

    // Session créée avec mfaVerifiedAt = null : si la MFA est active, le guard
    // bloque tout sauf /auth/me, /auth/logout et /auth/mfa/challenge.
    return {
      sessionToken: rawToken,
      expiresAt,
      userId: user.id,
      mfaRequired: user.mfaEnabled,
    };
  }

  async logout(rawToken: string): Promise<void> {
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    await this.prisma.session.updateMany({
      where: { tokenHash, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Réponse identique que l'email existe ou non (pas d'énumération). */
  async forgotPassword(email: string): Promise<{ accepted: true }> {
    const user = await this.prisma.user.findUnique({
      where: { email: email.toLowerCase() },
    });
    if (user && this.queues) {
      const raw = await this.issueUserToken(user.id, 'password_reset');
      try {
        await this.queues.enqueue(
          'email',
          'password_reset',
          {
            email: user.email,
            locale: normalizeLocale(user.preferredLocale),
            link: `${publicBaseUrl()}/reset-password?token=${raw}`,
          },
          `password_reset_${user.id}_${Date.now()}`,
        );
      } catch (err) {
        // Même réponse que pour un email inconnu (pas d'énumération) : l'échec
        // n'est visible que dans les journaux.
        this.logger.error(
          `password_reset email not queued user=${user.id}: ${(err as Error).message}`,
        );
      }
    }
    return { accepted: true };
  }

  resetPassword(token: string, newPassword: string) {
    return this.consumeToken(token, 'password_reset', newPassword);
  }

  /**
   * Memberships actives (non archivées) de l'utilisateur, toutes organisations
   * confondues, de la plus ancienne à la plus récente : la première désigne
   * l'organisation par défaut de la session.
   *
   * La table `membership` est sous FORCE RLS pour le rôle runtime
   * `gopaas_sign_app` : cette lecture inter-organisations passe par la fonction
   * SECURITY DEFINER `auth_memberships_for_user` (prisma/sql/auth-lookups.sql),
   * qui ne renvoie que l'organisation et le rôle.
   */
  async listActiveMemberships(
    userId: string,
  ): Promise<Array<{ organizationId: string; role: string }>> {
    const rows = await this.prisma.$queryRaw<
      Array<{ organization_id: string; role: string }>
    >`SELECT organization_id, role FROM auth_memberships_for_user(${userId}::uuid)`;
    return rows.map((r) => ({ organizationId: r.organization_id, role: r.role }));
  }

  /**
   * Memberships actives avec leur organisation (id, nom, langue, statut).
   * Chaque ligne est relue dans le contexte RLS de son organisation.
   */
  async listMembershipsWithOrganization(userId: string) {
    const active = await this.listActiveMemberships(userId);
    const rows = [];
    for (const { organizationId } of active) {
      const row = await this.prisma.withOrganization(organizationId, (tx) =>
        tx.membership.findFirst({
          where: { userId, organizationId, archivedAt: null },
          include: {
            organization: {
              select: { id: true, name: true, defaultLocale: true, status: true },
            },
          },
        }),
      );
      if (row) rows.push(row);
    }
    return rows;
  }

  /**
   * Vrai si l'utilisateur est owner ou admin (membership non archivée) d'au
   * moins une organisation. Point d'accès unique pour la politique MFA.
   */
  async hasPrivilegedMembership(userId: string): Promise<boolean> {
    const memberships = await this.listActiveMemberships(userId);
    return memberships.some((m) => m.role === 'owner' || m.role === 'admin');
  }

  /**
   * Membership active (non archivée) de l'utilisateur dans exactement cette
   * organisation, ou null. Sert à valider l'en-tête `x-organization-id`.
   */
  async findActiveMembership(
    userId: string,
    organizationId: string,
  ): Promise<{ organizationId: string; role: string } | null> {
    const wanted = organizationId.toLowerCase();
    const memberships = await this.listActiveMemberships(userId);
    return memberships.find((m) => m.organizationId === wanted) ?? null;
  }

  /** En production, un owner/admin sans MFA doit l'enrôler avant tout autre accès. */
  async isMfaEnrollmentRequired(userId: string, mfaEnabled: boolean): Promise<boolean> {
    if (mfaEnabled || process.env.NODE_ENV !== 'production') return false;
    return this.hasPrivilegedMembership(userId);
  }

  /** Clé de chiffrement des secrets TOTP ; 503 si absente ou invalide. */
  private totpKey(): Buffer {
    try {
      return loadDataKey(process.env);
    } catch (err) {
      this.logger.error(`TOTP secret encryption unavailable: ${(err as Error).message}`);
      throw new ServiceUnavailableException({
        code: 'MFA_SECRET_STORAGE_UNAVAILABLE',
        message: 'MFA secret encryption is not configured',
      });
    }
  }

  /**
   * Vérifie un code TOTP contre le secret stocké (`v1:…` chiffré par
   * `sealSecret`). Une valeur héritée en clair (sans préfixe `v1:`) est
   * acceptée, puis rechiffrée après un code valide. Le secret n'est jamais
   * journalisé.
   */
  private async checkTotp(userId: string, stored: string, token: string): Promise<void> {
    const legacy = !stored.startsWith(SEALED_PREFIX);
    let secret = stored;
    if (!legacy) {
      const key = this.totpKey();
      try {
        secret = openSecret(stored, key);
      } catch (err) {
        // Clé changée ou valeur altérée : réinitialiser la MFA (RUNBOOK §18).
        this.logger.error(`TOTP secret of user ${userId} unreadable: ${(err as Error).message}`);
        throw new ServiceUnavailableException({
          code: 'MFA_SECRET_STORAGE_UNAVAILABLE',
          message: 'MFA secret cannot be read',
        });
      }
    }
    if (!authenticator.verify({ token: String(token ?? ''), secret })) {
      throw new UnauthorizedException({
        code: 'MFA_INVALID',
        message: 'Invalid MFA token',
      });
    }
    if (legacy) await this.resealLegacySecret(userId, stored);
  }

  /**
   * Rechiffre une valeur héritée en clair après un code valide. Conditionnel :
   * ne remplace que la valeur vérifiée (pas une réinitialisation ou un nouvel
   * enrôlement survenu entre-temps). Sans clé, la connexion n'est pas bloquée.
   */
  private async resealLegacySecret(userId: string, legacy: string): Promise<void> {
    let key: Buffer;
    try {
      key = loadDataKey(process.env);
    } catch (err) {
      this.logger.warn(
        `legacy TOTP secret of user ${userId} left unencrypted: ${(err as Error).message}`,
      );
      return;
    }
    await this.prisma.user.updateMany({
      where: { id: userId, mfaSecretEncrypted: legacy },
      data: { mfaSecretEncrypted: sealSecret(legacy, key) },
    });
  }

  private markSessionMfaVerified(sessionId: string) {
    return this.prisma.session.update({
      where: { id: sessionId },
      data: { mfaVerifiedAt: new Date() },
    });
  }

  /** Génère un nouveau secret TOTP pour l'utilisateur de la session (MFA pas encore active). */
  async mfaSetup(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.mfaEnabled) {
      throw new ConflictException({
        code: 'MFA_ALREADY_ENABLED',
        message: 'MFA is already enabled',
      });
    }
    const key = this.totpKey();
    const secret = authenticator.generateSecret();
    // Ne remplace le secret que si la MFA n'a pas été activée entre-temps.
    const updated = await this.prisma.user.updateMany({
      where: { id: userId, mfaEnabled: false },
      data: { mfaSecretEncrypted: sealSecret(secret, key) },
    });
    if (updated.count !== 1) {
      throw new ConflictException({
        code: 'MFA_ALREADY_ENABLED',
        message: 'MFA is already enabled',
      });
    }
    const otpauth = authenticator.keyuri(user.email, 'GoPaaS Sign', secret);
    return { secret, otpauth };
  }

  /** Confirme l'enrôlement : active la MFA et marque la session courante vérifiée. */
  async mfaVerify(userId: string, sessionId: string, token: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.mfaSecretEncrypted) {
      throw new BadRequestException({
        code: 'MFA_NOT_SETUP',
        message: 'MFA not set up',
      });
    }
    await this.checkTotp(userId, user.mfaSecretEncrypted, token);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { mfaEnabled: true },
      }),
      this.markSessionMfaVerified(sessionId),
    ]);
    return { enabled: true };
  }

  /** Second facteur à la connexion : vérifie le code et marque la session. */
  async mfaChallenge(userId: string, sessionId: string, token: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.mfaEnabled || !user.mfaSecretEncrypted) {
      throw new BadRequestException({
        code: 'MFA_NOT_ENABLED',
        message: 'MFA is not enabled for this user',
      });
    }
    await this.checkTotp(userId, user.mfaSecretEncrypted, token);
    await this.markSessionMfaVerified(sessionId);
    return { verified: true };
  }

  /** OIDC Authorization Code + PKCE start stub. */
  oidcStart(provider: string): { authorizationUrl: string; state: string } {
    const issuer =
      process.env.OIDC_ISSUER ??
      process.env[`OIDC_${provider.toUpperCase()}_ISSUER`] ??
      'https://oidc.example.com';
    const clientId =
      process.env.OIDC_CLIENT_ID ?? 'gopaas-sign';
    const redirectUri =
      process.env.OIDC_REDIRECT_URI ??
      'http://localhost:3000/api/v1/auth/oidc/callback';
    const state = randomBytes(16).toString('hex');
    const authorizationUrl =
      `${issuer.replace(/\/$/, '')}/authorize` +
      `?client_id=${encodeURIComponent(clientId)}` +
      `&response_type=code` +
      `&scope=${encodeURIComponent('openid email profile')}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&state=${state}` +
      `&code_challenge_method=S256`;
    return { authorizationUrl, state };
  }

  /**
   * OIDC callback stub — documents jose JWKS verification path.
   * Full Authorization Code exchange lands in Gate G1.
   */
  async oidcCallback(
    provider: string,
    _code: string,
    _state: string,
  ): Promise<{ linked: boolean; provider: string; issuer: string }> {
    const issuer =
      process.env.OIDC_ISSUER ??
      process.env[`OIDC_${provider.toUpperCase()}_ISSUER`] ??
      'https://oidc.example.com';
    // Keep jose wired for future id_token verification:
    // const jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
    // await jwtVerify(idToken, jwks, { issuer, audience: clientId });
    void createRemoteJWKSet;
    void jwtVerify;
    return { linked: false, provider, issuer };
  }
}
