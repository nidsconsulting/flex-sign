import { Global, Inject, Injectable, Logger, Module } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';

/** Événements émis vers les points d'accès webhook des organisations. */
export type WebhookEventType =
  | 'request.sent'
  | 'recipient.completed'
  | 'request.completed'
  | 'request.declined'
  | 'request.cancelled';

export interface WebhookEventData {
  request_id: string;
  recipient_id?: string;
}

/** Émet un événement dans la transaction en cours. */
export type EmitWebhook = (type: WebhookEventType, data: WebhookEventData) => Promise<void>;

type Tx = Prisma.TransactionClient;

/**
 * Point unique d'émission des webhooks (boîte d'envoi transactionnelle) :
 * les lignes `webhook_delivery` sont créées dans la transaction du changement
 * d'état, les jobs `{ organizationId, deliveryId }` ne sont mis en file
 * qu'après la validation — jamais pour une transaction annulée. Ni URL ni
 * secret ne transitent par Redis : le worker relit tout sous RLS.
 */
@Injectable()
export class WebhookEventsService {
  private readonly logger = new Logger(WebhookEventsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(QueueService) private readonly queues: QueueService,
  ) {}

  /**
   * `prisma.withOrganization` + `emit` : les événements émis par `fn` sont
   * enregistrés dans la même transaction et mis en file après sa validation.
   */
  async transaction<T>(
    organizationId: string,
    fn: (tx: Tx, emit: EmitWebhook) => Promise<T>,
  ): Promise<T> {
    const deliveryIds: string[] = [];
    const result = await this.prisma.withOrganization(organizationId, (tx) =>
      fn(tx, async (type, data) => {
        deliveryIds.push(...(await this.record(tx, organizationId, type, data)));
      }),
    );
    for (const deliveryId of deliveryIds) {
      try {
        await this.queues.enqueue(
          'webhook',
          'deliver',
          { organizationId, deliveryId },
          `delivery_${deliveryId}`,
        );
      } catch (err) {
        // Le changement d'état est validé : ne pas le faire échouer. La
        // livraison reste `pending` en base (visible pour l'exploitation).
        this.logger.error(
          `webhook enqueue failed delivery=${deliveryId}: ${(err as Error).message}`,
        );
      }
    }
    return result;
  }

  /** Une livraison `pending` par point d'accès actif ; renvoie leurs identifiants. */
  private async record(
    tx: Tx,
    organizationId: string,
    type: WebhookEventType,
    data: WebhookEventData,
  ): Promise<string[]> {
    const endpoints = await tx.webhookEndpoint.findMany({
      where: { organizationId, enabled: true },
      select: { id: true },
    });
    if (endpoints.length === 0) return [];

    const request = await tx.signatureRequest.findFirst({
      where: { id: data.request_id, organizationId },
      select: { externalReference: true, status: true },
    });
    const eventId = randomUUID();
    const payload = {
      id: eventId,
      type,
      created_at: new Date().toISOString(),
      organization_id: organizationId,
      data: {
        ...data,
        external_reference: request?.externalReference ?? null,
        status: request?.status ?? null,
      },
    };

    const ids: string[] = [];
    for (const ep of endpoints) {
      const delivery = await tx.webhookDelivery.create({
        data: {
          organizationId,
          endpointId: ep.id,
          eventId,
          eventType: type,
          payload: payload as Prisma.InputJsonValue,
          status: 'pending',
        },
        select: { id: true },
      });
      ids.push(delivery.id);
    }
    return ids;
  }
}

/** Global : utilisé par les demandes, le portail signataire et la finalisation. */
@Global()
@Module({
  providers: [WebhookEventsService],
  exports: [WebhookEventsService],
})
export class WebhookEventsModule {}
