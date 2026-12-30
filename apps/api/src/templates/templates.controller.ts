import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseIntPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { FieldType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  OrgContext,
  OrgContextPayload,
} from '../common/decorators/org-context.decorator';
import { CombinedAuthGuard } from '../common/guards/combined-auth.guard';
import { Roles, WRITER_ROLES } from '../common/decorators/roles.decorator';
import { TemplatesService } from './templates.service';

class CreateTemplateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;
}

/**
 * Champ d'un modèle. Coordonnées normalisées 0..1 par rapport à la page,
 * origine en haut à gauche ; `page` commence à 1.
 */
export class TemplateFieldDto {
  @IsInt()
  @Min(1)
  page!: number;

  @IsNumber()
  @Min(0)
  @Max(1)
  x!: number;

  @IsNumber()
  @Min(0)
  @Max(1)
  y!: number;

  @IsNumber()
  @Min(0.001)
  @Max(1)
  width!: number;

  @IsNumber()
  @Min(0.001)
  @Max(1)
  height!: number;

  @IsOptional()
  @IsNumber()
  rotation?: number;

  @IsEnum(FieldType)
  type!: FieldType;

  @IsOptional()
  @IsBoolean()
  required?: boolean;

  /** Rôle du destinataire qui remplit le champ (`signer`, `signer_2`, …). */
  @Matches(/^[a-z][a-z0-9_]{0,31}$/)
  role_key!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  label_i18n_key?: string;
}

export class PublishVersionDto {
  @IsUUID()
  document_id!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => TemplateFieldDto)
  fields?: TemplateFieldDto[];
}

@ApiTags('templates')
@Controller('templates')
@UseGuards(CombinedAuthGuard)
export class TemplatesController {
  constructor(@Inject(TemplatesService) private readonly templates: TemplatesService) {}

  @Post()
  @Roles(WRITER_ROLES)
  create(@OrgContext() org: OrgContextPayload, @Body() body: CreateTemplateDto) {
    return this.templates.create(org.organizationId, body.name);
  }

  @Get()
  list(@OrgContext() org: OrgContextPayload) {
    return this.templates.list(org.organizationId);
  }

  @Get(':id')
  get(@OrgContext() org: OrgContextPayload, @Param('id') id: string) {
    return this.templates.get(org.organizationId, id);
  }

  @Post(':id/versions')
  @Roles(WRITER_ROLES)
  publish(
    @OrgContext() org: OrgContextPayload,
    @Param('id') id: string,
    @Body() body: PublishVersionDto,
  ) {
    return this.templates.publishVersion(
      org.organizationId,
      id,
      body.document_id,
      body.fields ?? [],
    );
  }

  @Get(':id/versions/:version')
  getVersion(
    @OrgContext() org: OrgContextPayload,
    @Param('id') id: string,
    @Param('version', ParseIntPipe) version: number,
  ) {
    return this.templates.getVersion(org.organizationId, id, version);
  }
}
