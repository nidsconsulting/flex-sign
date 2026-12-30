import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as argon2 from 'argon2';
import { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { OrgContextPayload } from '../decorators/org-context.decorator';
import { assertRoles } from './roles.guard';

/** Ligne renvoyée par `auth_api_credential_candidates(p_prefix)`. */
interface ApiCredentialCandidate {
  id: string;
  organization_id: string;
  secret_hash: string;
  scopes: string[];
  revoked_at: Date | null;
}

@Injectable()
export class ApiKeyAuthGuard implements CanActivate {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<
      Request & { org?: OrgContextPayload }
    >();

    const auth = request.headers.authorization;
    const headerKey = request.headers['x-api-key'] as string | undefined;
    let raw: string | undefined;
    if (auth?.startsWith('Bearer gsk_')) {
      raw = auth.slice('Bearer '.length);
    } else if (headerKey?.startsWith('gsk_')) {
      raw = headerKey;
    }

    if (!raw) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'API key required',
      });
    }

    const prefix = raw.slice(0, 12);
    // Organisation encore inconnue : `api_credential` est sous FORCE RLS pour le
    // rôle runtime, d'où la fonction SECURITY DEFINER (prisma/sql/auth-lookups.sql)
    // qui ne renvoie que les candidats actifs (non révoqués, non expirés).
    const candidates = await this.prisma.$queryRaw<ApiCredentialCandidate[]>`
      SELECT id, organization_id, secret_hash, scopes, revoked_at
      FROM auth_api_credential_candidates(${prefix})`;

    for (const cred of candidates) {
      if (cred.revoked_at) continue;
      const ok = await argon2.verify(cred.secret_hash, raw);
      if (ok) {
        request.org = {
          organizationId: cred.organization_id,
          apiCredentialId: cred.id,
          scopes: cred.scopes,
        };
        assertRoles(this.reflector, context, request.org);
        return true;
      }
    }

    throw new UnauthorizedException({
      code: 'UNAUTHORIZED',
      message: 'Invalid API key',
    });
  }
}
