import { Body, Controller, Get, Inject, Post, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsEmail, IsIn, IsOptional, IsString } from 'class-validator';
import { MembershipRole } from '@prisma/client';
import {
  OrgContext,
  OrgContextPayload,
} from '../common/decorators/org-context.decorator';
import { SessionAuthGuard } from '../common/guards/session-auth.guard';
import { CombinedAuthGuard } from '../common/guards/combined-auth.guard';
import { SignupEnabledGuard } from '../common/guards/signup-enabled.guard';
import { ADMIN_ROLES, Roles } from '../common/decorators/roles.decorator';
import { TenancyService } from './tenancy.service';

class CreateOrgDto {
  @IsString()
  name!: string;

  @IsOptional()
  @IsString()
  default_locale?: string;
}

class InviteDto {
  @IsEmail()
  email!: string;

  @IsOptional()
  @IsIn(['owner', 'admin', 'member', 'viewer'])
  role?: MembershipRole;
}

@ApiTags('organizations')
@Controller()
export class TenancyController {
  constructor(
    @Inject(TenancyService) private readonly tenancy: TenancyService,
  ) {}

  @Post('organizations')
  @UseGuards(SignupEnabledGuard, SessionAuthGuard)
  create(@OrgContext() org: OrgContextPayload, @Body() body: CreateOrgDto) {
    if (!org.userId) {
      return { code: 'UNAUTHORIZED', message: 'User session required' };
    }
    return this.tenancy.createOrganization(
      org.userId,
      body.name,
      body.default_locale,
    );
  }

  @Get('organizations/memberships')
  @UseGuards(SessionAuthGuard)
  listMemberships(@OrgContext() org: OrgContextPayload) {
    return this.tenancy.listMemberships(org.userId!);
  }

  // Membres : owner/admin en session uniquement (jamais une clé API) ; règles
  // d'attribution des rôles (owner, dernier owner) dans le service.
  @Post('organizations/invitations')
  @UseGuards(CombinedAuthGuard)
  @Roles(ADMIN_ROLES, { apiKey: false })
  invite(@OrgContext() org: OrgContextPayload, @Body() body: InviteDto) {
    return this.tenancy.inviteMember(
      org.organizationId,
      body.email,
      body.role ?? 'member',
      org.role as MembershipRole,
    );
  }
}
