import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomBytes, createHash } from 'node:crypto';
import {
  checkWebhookUrl,
  loadDataKey,
  parseAllowedInternalHosts,
  sealSecret,
} from '@gopaas-sign/server-runtime';
import { PrismaService } from '../prisma/prisma.service';

const WEBHOOK_ERROR_MESSAGES: Record<string, string> = {
  INVALID_WEBHOOK_URL: 'Invalid URL',
  WEBHOOK_HTTPS_REQUIRED: 'Webhook URL must use HTTPS',
  WEBHOOK_PRIVATE_HOST: 'Private hosts are not allowed',
  WEBHOOK_PRIVATE_IP: 'Private IP addresses are not allowed',
  WEBHOOK_FORBIDDEN_ADDRESS: 'Forbidden address',
};

@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);
  private readonly allowedInternalHosts = parseAllowedInternalHosts(
    process.env.WEBHOOK_ALLOWED_INTERNAL_HOSTS,
  );

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Blocks private / loopback / link-local / metadata IPs (anti-SSRF),
   * sauf hôtes internes explicitement autorisés par configuration (http admis
   * pour ceux-là seulement). La résolution DNS a lieu à l'envoi dans le worker.
   */
  assertSafeWebhookUrl(urlString: string): void {
    const verdict = checkWebhookUrl(urlString, this.allowedInternalHosts);
    if (verdict.ok) return;
    throw new BadRequestException({
      code: verdict.code,
      message: WEBHOOK_ERROR_MESSAGES[verdict.code],
    });
  }

  /**
   * Nouveau secret `whsec_…` : rendu une seule fois à l'appelant, stocké en
   * empreinte (hash, indice) et chiffré (le worker doit pouvoir signer).
   */
  private newSecret() {
    let key: Buffer;
    try {
      key = loadDataKey(process.env);
    } catch (err) {
      this.logger.error(`webhook secret encryption unavailable: ${(err as Error).message}`);
      throw new ServiceUnavailableException({
        code: 'WEBHOOK_SECRET_STORAGE_UNAVAILABLE',
        message: 'Webhook secret encryption is not configured',
      });
    }
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    return {
      secret,
      stored: {
        secretHash: createHash('sha256').update(secret).digest('hex'),
        secretHint: secret.slice(0, 10),
        secretEncrypted: sealSecret(secret, key),
      },
    };
  }

  async register(organizationId: string, url: string) {
    this.assertSafeWebhookUrl(url);
    const { secret, stored } = this.newSecret();
    const endpoint = await this.prisma.withOrganization(organizationId, (tx) =>
      tx.webhookEndpoint.create({
        data: { organizationId, url, ...stored },
      }),
    );
    return {
      id: endpoint.id,
      url: endpoint.url,
      secret, // shown once
      enabled: endpoint.enabled,
    };
  }

  list(organizationId: string) {
    return this.prisma.withOrganization(organizationId, (tx) =>
      tx.webhookEndpoint.findMany({
        where: { organizationId },
        select: {
          id: true,
          url: true,
          enabled: true,
          secretHint: true,
          createdAt: true,
        },
      }),
    );
  }

  async remove(organizationId: string, id: string) {
    await this.prisma.withOrganization(organizationId, async (tx) => {
      const ep = await tx.webhookEndpoint.findFirst({
        where: { id, organizationId },
      });
      if (!ep) {
        throw new NotFoundException({
          code: 'WEBHOOK_NOT_FOUND',
          message: 'Webhook endpoint not found',
        });
      }
      await tx.webhookDelivery.deleteMany({ where: { endpointId: id } });
      await tx.webhookEndpoint.delete({ where: { id } });
    });
    return { deleted: true };
  }

  async rotateSecret(organizationId: string, id: string) {
    const { secret, stored } = this.newSecret();
    await this.prisma.withOrganization(organizationId, async (tx) => {
      const ep = await tx.webhookEndpoint.findFirst({
        where: { id, organizationId },
      });
      if (!ep) {
        throw new NotFoundException({
          code: 'WEBHOOK_NOT_FOUND',
          message: 'Webhook endpoint not found',
        });
      }
      await tx.webhookEndpoint.update({
        where: { id },
        data: stored,
      });
    });
    return { id, secret };
  }
}
