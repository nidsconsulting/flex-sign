import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { SignatureRequestStatus } from '@prisma/client';
import {
  OrgContext,
  OrgContextPayload,
} from '../common/decorators/org-context.decorator';
import { CombinedAuthGuard } from '../common/guards/combined-auth.guard';
import { Roles, WRITER_ROLES } from '../common/decorators/roles.decorator';
import { IdempotencyOmit } from '../common/decorators/skip-idempotency.decorator';
import { RequestsService } from './requests.service';

class RecipientDto {
  @IsString()
  name!: string;

  @IsEmail()
  email!: string;

  @IsOptional()
  @IsString()
  locale?: string;

  @IsInt()
  order_index!: number;

  @IsOptional()
  @IsString()
  role_key?: string;
}

class CreateRequestDto {
  @IsUUID()
  document_id!: string;

  @IsOptional()
  @IsUUID()
  template_version_id?: string;

  @IsOptional()
  @IsString()
  external_reference?: string;

  @IsOptional()
  @IsIn(['parallel', 'sequential'])
  ordering?: 'parallel' | 'sequential';

  @IsOptional()
  @IsString()
  expires_at?: string;

  @IsOptional()
  @IsString()
  message?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RecipientDto)
  recipients!: RecipientDto[];
}

@ApiTags('signature-requests')
@Controller('signature-requests')
@UseGuards(CombinedAuthGuard)
export class RequestsController {
  constructor(@Inject(RequestsService) private readonly requests: RequestsService) {}

  @Post()
  @Roles(WRITER_ROLES)
  create(@OrgContext() org: OrgContextPayload, @Body() body: CreateRequestDto) {
    const createdBy = org.userId ?? org.apiCredentialId ?? org.organizationId;
    return this.requests.create(org.organizationId, createdBy, body);
  }

  @Get()
  list(
    @OrgContext() org: OrgContextPayload,
    @Query('status') status?: SignatureRequestStatus,
  ) {
    return this.requests.list(org.organizationId, status);
  }

  @Get(':id')
  get(@OrgContext() org: OrgContextPayload, @Param('id') id: string) {
    return this.requests.get(org.organizationId, id);
  }

  // Jetons bruts rendus une seule fois : jamais dans le cache d'idempotence.
  @Post(':id/send')
  @Roles(WRITER_ROLES)
  @IdempotencyOmit(['invitation_tokens'])
  send(@OrgContext() org: OrgContextPayload, @Param('id') id: string) {
    return this.requests.send(org.organizationId, id);
  }

  @Post(':id/cancel')
  @Roles(WRITER_ROLES)
  cancel(@OrgContext() org: OrgContextPayload, @Param('id') id: string) {
    return this.requests.cancel(org.organizationId, id);
  }

  @Post(':id/remind')
  @Roles(WRITER_ROLES)
  remind(@OrgContext() org: OrgContextPayload, @Param('id') id: string) {
    return this.requests.remind(org.organizationId, id);
  }
}
