import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';
import {
  OrgContext,
  OrgContextPayload,
} from '../common/decorators/org-context.decorator';
import { CombinedAuthGuard } from '../common/guards/combined-auth.guard';
import { ADMIN_ROLES, Roles } from '../common/decorators/roles.decorator';
import { SkipIdempotency } from '../common/decorators/skip-idempotency.decorator';
import { WebhooksService } from './webhooks.service';

export class RegisterWebhookDto {
  // Forme et schéma (https, ou http pour un hôte de WEBHOOK_ALLOWED_INTERNAL_HOSTS)
  // validés par la politique partagée checkWebhookUrl dans le service.
  @IsString()
  @MaxLength(2048)
  url!: string;
}

@ApiTags('webhooks')
@Controller('webhook-endpoints')
@UseGuards(CombinedAuthGuard)
export class WebhooksController {
  constructor(@Inject(WebhooksService) private readonly webhooks: WebhooksService) {}

  // Gestion des points d'accès : owner/admin, ou la clé API de l'intégration
  // (procédure d'enregistrement documentée : README du SDK PHP, RUNBOOK §15).
  // SkipIdempotency : la réponse contient le secret de signature (whsec_…).
  @Post()
  @Roles(ADMIN_ROLES)
  @SkipIdempotency()
  register(
    @OrgContext() org: OrgContextPayload,
    @Body() body: RegisterWebhookDto,
  ) {
    return this.webhooks.register(org.organizationId, body.url);
  }

  @Get()
  list(@OrgContext() org: OrgContextPayload) {
    return this.webhooks.list(org.organizationId);
  }

  @Delete(':id')
  @Roles(ADMIN_ROLES)
  remove(@OrgContext() org: OrgContextPayload, @Param('id') id: string) {
    return this.webhooks.remove(org.organizationId, id);
  }

  @Post(':id/rotate-secret')
  @Roles(ADMIN_ROLES)
  @SkipIdempotency()
  rotate(@OrgContext() org: OrgContextPayload, @Param('id') id: string) {
    return this.webhooks.rotateSecret(org.organizationId, id);
  }
}
