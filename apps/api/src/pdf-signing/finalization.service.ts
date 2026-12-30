import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { S3StorageService } from '../storage/s3-storage.service';
import { EvidenceService } from '../evidence/evidence.service';
import { VisualPdfSigningProvider } from './visual-pdf-signing.provider';
import { VisualComposeInput } from './pdf-signing.types';
import { hashChainedEvent } from '../common/utils/event-hash';
import { WebhookEventsService } from '../webhooks/webhook-events.service';
import {
  assertTransition,
  SignatureRequestStatus,
} from '../common/utils/request-state-machine';

const NOT_FULLY_SIGNED = {
  code: 'REQUEST_NOT_FULLY_SIGNED',
  message: 'Request cannot be finalized: not every recipient has completed signing',
};

function canForceComplete(from: SignatureRequestStatus): boolean {
  return from === 'finalization_failed';
}

/** États d'où la finalisation peut partir. */
const FINALIZABLE: SignatureRequestStatus[] = [
  'sent',
  'in_progress',
  'finalizing',
  'finalization_failed',
];

@Injectable()
export class FinalizationService {
  private readonly logger = new Logger(FinalizationService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(S3StorageService) private readonly storage: S3StorageService,
    @Inject(VisualPdfSigningProvider) private readonly visual: VisualPdfSigningProvider,
    @Inject(EvidenceService) private readonly evidence: EvidenceService,
    @Inject(WebhookEventsService) private readonly webhookEvents: WebhookEventsService,
  ) {}

  /**
   * Compose le PDF signé, l'écrit dans S3, passe la demande à `completed`
   * (événement `pdf.finalized`, webhook `request.completed`) puis scelle la
   * preuve. Idempotent et rejouable : une demande restée `finalizing` (échec
   * S3 transitoire…) est finalisée par le rejeu ; une demande déjà `completed`
   * sans preuve est scellée ; deux appels concurrents ne produisent qu'un
   * `pdf.finalized` (verrou de ligne sur la demande).
   */
  async finalize(organizationId: string, requestId: string) {
    const req = await this.prisma.withOrganization(organizationId, (tx) =>
      tx.signatureRequest.findFirst({
        where: { id: requestId, organizationId },
        include: {
          document: true,
          fields: true,
          recipients: true,
        },
      }),
    );
    if (!req?.document) {
      throw new NotFoundException({
        code: 'REQUEST_NOT_FOUND',
        message: 'Request or source document missing',
      });
    }

    if (req.status === 'completed') {
      // Preuve manquante si un premier passage a échoué après la transition.
      const evidence = await this.evidence.exportPackage(organizationId, requestId);
      return {
        already_completed: true,
        request_id: requestId,
        evidence_package_id: evidence.evidence_package_id,
      };
    }
    if (!FINALIZABLE.includes(req.status as SignatureRequestStatus)) {
      throw new ConflictException({
        code: 'INVALID_STATE_TRANSITION',
        message: `Request cannot be finalized from status ${req.status}`,
      });
    }

    // Garde-fou : on ne scelle (irréversible) qu'une demande dont tous les
    // destinataires ont signé. Revérifié sous verrou plus bas.
    if (!req.recipients.every((r) => r.status === 'completed')) {
      throw new ConflictException(NOT_FULLY_SIGNED);
    }

    const sourcePdf = await this.storage.getObjectBuffer(req.document.objectKey);
    const overlays = this.buildOverlays(req.fields, req.recipients);
    const composed = await this.visual.composeVisual({
      sourcePdf,
      overlays,
    });

    const objectKey = this.storage.buildSignedKey(
      organizationId,
      requestId,
      composed.sha256,
    );
    await this.storage.putObject(objectKey, composed.pdf);

    const won = await this.webhookEvents.transaction(organizationId, async (tx, emit) => {
      // Même ordre de verrous que le portail : la demande d'abord.
      await tx.$queryRaw`SELECT id FROM signature_request WHERE id = ${requestId}::uuid FOR UPDATE`;
      const current = await tx.signatureRequest.findUniqueOrThrow({
        where: { id: requestId },
        select: { status: true },
      });
      let from = current.status as SignatureRequestStatus;
      // Finalisé entre-temps par un appel concurrent : son PDF fait foi.
      if (from === 'completed') return false;
      if (!FINALIZABLE.includes(from)) return false;
      const recipients = await tx.recipient.findMany({
        where: { signatureRequestId: requestId },
        select: { status: true },
      });
      if (!recipients.every((r) => r.status === 'completed')) {
        throw new ConflictException(NOT_FULLY_SIGNED);
      }

      await this.appendEvent(tx, organizationId, requestId, 'pdf.finalized', {
        source_sha256: req.document!.sha256,
        final_sha256: composed.sha256,
        object_key: objectKey,
      });

      // Normalize toward finalizing → completed when intermediate states were skipped.
      if (from === 'sent' || from === 'in_progress') {
        await tx.signatureRequest.update({
          where: { id: requestId },
          data: { status: 'finalizing' },
        });
        await this.appendEvent(tx, organizationId, requestId, 'status.finalizing', {
          from,
          to: 'finalizing',
        });
        from = 'finalizing';
      }

      if (from === 'finalizing' || canForceComplete(from)) {
        assertTransition('finalizing', 'completed');
        await tx.signatureRequest.update({
          where: { id: requestId },
          data: { status: 'completed' },
        });
        await this.appendEvent(tx, organizationId, requestId, 'status.completed', {
          from: 'finalizing',
          to: 'completed',
        });
        await emit('request.completed', { request_id: requestId });
      }
      return true;
    });

    // Preuve construite depuis la base (événement pdf.finalized retenu), donc
    // identique quel que soit l'appel concurrent qui a finalisé.
    const evidence = await this.evidence.exportPackage(organizationId, requestId);

    if (won) {
      this.logger.log(`Finalized request=${requestId} sha256=${composed.sha256}`);
    }
    const manifest = evidence.manifest as { final_sha256?: unknown };
    return {
      request_id: requestId,
      final_sha256: won ? composed.sha256 : (manifest.final_sha256 as string | null),
      object_key: won ? objectKey : undefined,
      evidence_package_id: evidence.evidence_package_id,
      ...(won ? {} : { already_completed: true }),
    };
  }

  private buildOverlays(
    fields: Array<{
      page: number;
      x: number;
      y: number;
      width: number;
      height: number;
      type: string;
      valueRef: string | null;
      recipientId: string;
    }>,
    recipients: Array<{ id: string; name: string }>,
  ): VisualComposeInput['overlays'] {
    const byRecipient = new Map(recipients.map((r) => [r.id, r]));
    const overlays: VisualComposeInput['overlays'] = [];

    for (const f of fields) {
      if (!f.valueRef) continue;
      const recipient = byRecipient.get(f.recipientId);
      const base = {
        page: f.page,
        x: f.x,
        y: f.y,
        width: f.width,
        height: f.height,
        type: f.type as VisualComposeInput['overlays'][number]['type'],
      };
      if (f.valueRef.startsWith('data:image/')) {
        const b64 = f.valueRef.split(',')[1] ?? '';
        overlays.push({ ...base, imagePng: Buffer.from(b64, 'base64') });
      } else {
        overlays.push({
          ...base,
          value: f.valueRef || recipient?.name || f.type,
        });
      }
    }

    if (overlays.length === 0) {
      const names = recipients.map((r) => r.name).join(', ');
      overlays.push({
        page: 1,
        x: 0.08,
        y: 0.88,
        width: 0.7,
        height: 0.06,
        type: 'text',
        value: `Signed electronically — ${names} — ${new Date().toISOString().slice(0, 10)}`,
      });
    }

    return overlays;
  }

  private async appendEvent(
    tx: Parameters<Parameters<PrismaService['withOrganization']>[1]>[0],
    organizationId: string,
    requestId: string,
    type: string,
    metadata: Record<string, unknown>,
  ) {
    const last = await tx.signatureEvent.findFirst({
      where: { signatureRequestId: requestId },
      orderBy: { occurredAt: 'desc' },
    });
    const prevHash = last?.eventHash ?? '0'.repeat(64);
    const payload = { type, ...metadata, occurred_at: new Date().toISOString() };
    const eventHash = hashChainedEvent(prevHash, payload);
    await tx.signatureEvent.create({
      data: {
        organizationId,
        signatureRequestId: requestId,
        type,
        actorType: 'system',
        metadata: payload,
        prevHash,
        eventHash,
      },
    });
  }
}
