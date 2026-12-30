import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  DEFAULT_LINK_TTL_MS,
  newSigningToken,
  rotateSigningToken,
  signerEmailJob,
} from './signer-invitations';
import { OrderingMode, SignatureRequestStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { WebhookEventsService } from '../webhooks/webhook-events.service';
import { normalizeLocale } from '../common/utils/normalize-locale';
import { hashChainedEvent } from '../common/utils/event-hash';
import {
  assertTransition,
  InvalidStateTransitionError,
  SignatureRequestStatus as SmStatus,
} from '../common/utils/request-state-machine';

export interface CreateRecipientInput {
  name: string;
  email: string;
  locale?: string;
  order_index: number;
  role_key?: string;
}

export interface CreateRequestInput {
  document_id: string;
  template_version_id?: string | null;
  external_reference?: string;
  ordering?: OrderingMode;
  expires_at?: string;
  message?: string;
  recipients: CreateRecipientInput[];
}

@Injectable()
export class RequestsService {
  private readonly logger = new Logger(RequestsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(QueueService) private readonly queues: QueueService,
    @Inject(WebhookEventsService) private readonly webhookEvents: WebhookEventsService,
  ) {}

  create(
    organizationId: string,
    createdBy: string,
    input: CreateRequestInput,
  ) {
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const request = await tx.signatureRequest.create({
        data: {
          organizationId,
          documentId: input.document_id,
          templateVersionId: input.template_version_id ?? null,
          externalReference: input.external_reference,
          ordering: input.ordering ?? 'sequential',
          expiresAt: input.expires_at ? new Date(input.expires_at) : null,
          message: input.message,
          createdBy,
          status: 'draft',
          recipients: {
            create: input.recipients.map((r) => ({
              organizationId,
              name: r.name,
              email: r.email.toLowerCase(),
              locale: normalizeLocale(r.locale),
              orderIndex: r.order_index,
              roleKey: r.role_key ?? 'signer',
            })),
          },
        },
        include: { recipients: true },
      });

      // Snapshot template fields → request_field assigned by role_key.
      if (input.template_version_id) {
        const tv = await tx.templateVersion.findFirst({
          where: { id: input.template_version_id, organizationId },
          include: { fields: true },
        });
        if (tv) {
          const sortedRecipients = [...request.recipients].sort(
            (a, b) => a.orderIndex - b.orderIndex,
          );
          for (const f of tv.fields) {
            const recipient =
              sortedRecipients.find((r) => r.roleKey === f.roleKey) ??
              sortedRecipients[0];
            if (!recipient) continue;
            await tx.requestField.create({
              data: {
                organizationId,
                signatureRequestId: request.id,
                recipientId: recipient.id,
                page: f.page,
                x: f.x,
                y: f.y,
                width: f.width,
                height: f.height,
                rotation: f.rotation,
                type: f.type,
                required: f.required,
                roleKey: f.roleKey,
                labelI18nKey: f.labelI18nKey,
              },
            });
          }
        }
      }

      await this.transition(tx, request.id, 'draft', 'ready');
      return tx.signatureRequest.findUniqueOrThrow({
        where: { id: request.id },
        include: { recipients: true, fields: true },
      });
    });
  }

  list(organizationId: string, status?: SignatureRequestStatus) {
    return this.prisma.withOrganization(organizationId, (tx) =>
      tx.signatureRequest.findMany({
        where: {
          organizationId,
          ...(status ? { status } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: { recipients: true },
      }),
    );
  }

  async get(organizationId: string, id: string) {
    const req = await this.prisma.withOrganization(organizationId, (tx) =>
      tx.signatureRequest.findFirst({
        where: { id, organizationId },
        include: { recipients: true, events: { orderBy: { occurredAt: 'asc' } } },
      }),
    );
    if (!req) {
      throw new NotFoundException({
        code: 'REQUEST_NOT_FOUND',
        message: 'Signature request not found',
      });
    }
    return req;
  }

  async send(organizationId: string, id: string) {
    const result = await this.webhookEvents.transaction(organizationId, async (tx, emit) => {
      const req = await tx.signatureRequest.findFirst({
        where: { id, organizationId },
        include: { recipients: true },
      });
      if (!req) {
        throw new NotFoundException({
          code: 'REQUEST_NOT_FOUND',
          message: 'Signature request not found',
        });
      }
      await this.transition(tx, id, req.status as SmStatus, 'sent');

      const tokens: Array<{ recipientId: string; token: string; orderIndex: number }> =
        [];
      const sorted = [...req.recipients].sort((a, b) => a.orderIndex - b.orderIndex);
      for (const recipient of sorted) {
        const { token, tokenHash } = newSigningToken();
        await tx.recipientSession.create({
          data: {
            organizationId,
            recipientId: recipient.id,
            tokenHash,
            expiresAt: req.expiresAt ?? new Date(Date.now() + DEFAULT_LINK_TTL_MS),
          },
        });
        await tx.recipient.update({
          where: { id: recipient.id },
          data: { status: 'sent' },
        });
        tokens.push({
          recipientId: recipient.id,
          token,
          orderIndex: recipient.orderIndex,
        });
      }

      if (req.documentId) {
        await tx.document.updateMany({
          where: { id: req.documentId, organizationId },
          data: { immutable: true },
        });
      }

      await emit('request.sent', { request_id: id });

      // Parallèle : tous invités. Séquentiel : le premier seulement ; le suivant
      // l'est à son tour (PublicSigningService.complete, nouveau jeton).
      const toInvite = req.ordering === 'sequential' ? tokens.slice(0, 1) : tokens;
      const invitations: Array<Record<string, unknown>> = [];
      for (const t of toInvite) {
        invitations.push(
          await signerEmailJob(tx, {
            organizationId,
            requestId: id,
            recipientId: t.recipientId,
            token: t.token,
          }),
        );
      }
      return { id, tokens, invitations };
    });

    for (const job of result.invitations) {
      await this.enqueueEmail('invitation', job, `invite_${String(job.recipientId)}`);
    }
    const request = await this.get(organizationId, id);
    // Tokens returned once for API/SDK integrations (never stored in plaintext).
    return {
      ...request,
      invitation_tokens: result.tokens.map((t) => ({
        recipient_id: t.recipientId,
        token: t.token,
      })),
    };
  }

  async cancel(organizationId: string, id: string) {
    await this.webhookEvents.transaction(organizationId, async (tx, emit) => {
      const req = await tx.signatureRequest.findFirst({
        where: { id, organizationId },
      });
      if (!req) {
        throw new NotFoundException({
          code: 'REQUEST_NOT_FOUND',
          message: 'Signature request not found',
        });
      }
      await this.transition(tx, id, req.status as SmStatus, 'cancelled');
      await emit('request.cancelled', { request_id: id });
    });
    return this.get(organizationId, id);
  }

  /**
   * Relance par email, avec un nouveau lien (le précédent cesse de
   * fonctionner), des destinataires non terminés dont c'est le tour : tous en
   * parallèle, le premier non terminé en séquentiel. Demande ouverte seulement.
   */
  async remind(organizationId: string, id: string) {
    const jobs = await this.prisma.withOrganization(organizationId, async (tx) => {
      // Même ordre de verrous que complete / decline : demande puis destinataires.
      await tx.$queryRaw`SELECT id FROM signature_request WHERE id = ${id}::uuid FOR UPDATE`;
      const req = await tx.signatureRequest.findFirst({
        where: { id, organizationId },
        include: { recipients: { orderBy: { orderIndex: 'asc' } } },
      });
      if (!req) {
        throw new NotFoundException({
          code: 'REQUEST_NOT_FOUND',
          message: 'Signature request not found',
        });
      }
      if (req.status !== 'sent' && req.status !== 'in_progress') {
        throw new ConflictException({
          code: 'REQUEST_NOT_OPEN',
          message: 'The signature request is not awaiting signatures',
        });
      }
      // Relance d'une demande échue : les liens sont morts, refuser clairement
      // plutôt que d'envoyer un lien inutilisable.
      if (req.expiresAt && req.expiresAt <= new Date()) {
        throw new ConflictException({
          code: 'REQUEST_EXPIRED',
          message: 'The signature request has expired; reminders cannot be sent',
        });
      }
      const pending = req.recipients.filter(
        (r) => r.status !== 'completed' && r.status !== 'declined' && r.status !== 'expired',
      );
      const due = req.ordering === 'sequential' ? pending.slice(0, 1) : pending;
      const out: Array<Record<string, unknown>> = [];
      for (const r of due) {
        const token = await rotateSigningToken(tx, {
          organizationId,
          recipientId: r.id,
          expiresAt: req.expiresAt,
        });
        out.push(
          await signerEmailJob(tx, { organizationId, requestId: id, recipientId: r.id, token }),
        );
      }
      return out;
    });
    for (const job of jobs) {
      await this.enqueueEmail('remind', job, `remind_${String(job.recipientId)}_${Date.now()}`);
    }
    return { queued: true, recipients: jobs.map((j) => j.recipientId) };
  }

  /** Email signataire après validation ; un échec de mise en file est journalisé. */
  private async enqueueEmail(name: string, data: Record<string, unknown>, jobId: string) {
    try {
      await this.queues.enqueue('email', name, data, jobId);
    } catch (err) {
      this.logger.error(
        `email ${name} enqueue failed request=${String(data.requestId)} recipient=${String(data.recipientId)}: ${(err as Error).message}`,
      );
    }
  }

  private async transition(
    tx: Parameters<Parameters<PrismaService['withOrganization']>[1]>[0],
    requestId: string,
    from: SmStatus,
    to: SmStatus,
    organizationId?: string,
  ) {
    try {
      assertTransition(from, to);
    } catch (err) {
      if (err instanceof InvalidStateTransitionError) {
        throw new ConflictException({
          code: 'INVALID_STATE_TRANSITION',
          message: err.message,
          details: { from, to },
        });
      }
      throw err;
    }

    const req = await tx.signatureRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: { organizationId: true },
    });
    const orgId = organizationId ?? req.organizationId;

    const last = await tx.signatureEvent.findFirst({
      where: { signatureRequestId: requestId },
      orderBy: { occurredAt: 'desc' },
    });
    const prevHash = last?.eventHash ?? '0'.repeat(64);
    const payload = {
      type: `status.${to}`,
      from,
      to,
      occurred_at: new Date().toISOString(),
    };
    const eventHash = hashChainedEvent(prevHash, payload);

    await tx.signatureRequest.update({
      where: { id: requestId },
      data: { status: to as SignatureRequestStatus },
    });
    await tx.signatureEvent.create({
      data: {
        organizationId: orgId,
        signatureRequestId: requestId,
        type: payload.type,
        actorType: 'system',
        metadata: payload,
        prevHash,
        eventHash,
      },
    });
  }
}
