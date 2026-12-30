import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { rotateSigningToken, signerEmailJob } from '../requests/signer-invitations';
import { normalizeLocale } from '../common/utils/normalize-locale';
import { organizationRequiresOtp } from '../common/utils/otp-policy';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import * as argon2 from 'argon2';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { FinalizationService } from '../pdf-signing/finalization.service';
import { WebhookEventsService } from '../webhooks/webhook-events.service';
import { hashChainedEvent } from '../common/utils/event-hash';
import {
  assertTransition,
  SignatureRequestStatus,
} from '../common/utils/request-state-machine';

type Tx = Prisma.TransactionClient;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const sessionNotFound = () =>
  new NotFoundException({
    code: 'SESSION_NOT_FOUND',
    message: 'Public session not found',
  });

const MAX_OTP_ATTEMPTS = 5;

/** États terminaux d'un destinataire : plus aucune action de signature. */
const isRecipientDone = (status: string) =>
  status === 'completed' || status === 'declined';

/** Session + destinataire + demande + politique OTP de l'organisation. */
const SESSION_INCLUDE = {
  recipient: {
    include: {
      signatureRequest: {
        include: { organization: { select: { settings: true, name: true } } },
      },
    },
  },
} satisfies Prisma.RecipientSessionInclude;

const otpLocked = () =>
  new BadRequestException({
    code: 'OTP_LOCKED',
    message: 'Too many invalid attempts. Request a new code.',
  });


/** En-tête portant le secret d'accès remis par `otp/verify`. */
export const SIGNING_ACCESS_HEADER = 'x-signing-access';

const sha256 = (value: string) => createHash('sha256').update(value).digest();

/**
 * Source unique de `otp_required` : la valeur renvoyée au portail et la règle
 * appliquée par `requireVerified` ne peuvent pas diverger.
 *
 * Tous les porteurs du lien partagent la même ligne de session : la
 * vérification n'est donc acquise qu'à celui qui présente le secret d'accès
 * remis par `otp/verify` (seul son SHA-256 est stocké, comparé en temps
 * constant). Un appel sans ce secret (échange du jeton) est toujours « en
 * attente » quand l'organisation exige l'OTP.
 */
function otpPending(
  session: {
    otpVerified: boolean;
    otpAccessHash: string | null;
    recipient: { signatureRequest: { organization: { settings: Prisma.JsonValue } } };
  },
  access?: string,
): boolean {
  if (!organizationRequiresOtp(session.recipient.signatureRequest.organization.settings)) {
    return false;
  }
  if (!session.otpVerified || !session.otpAccessHash || !access) return true;
  const stored = Buffer.from(session.otpAccessHash, 'hex');
  const given = sha256(access);
  return stored.length !== given.length || !timingSafeEqual(stored, given);
}

/**
 * Portail signataire (sans compte). Le runtime se connecte en `gopaas_sign_app`,
 * soumis à FORCE RLS : l'organisation de la session est d'abord résolue par une
 * fonction SECURITY DEFINER (prisma/sql/auth-lookups.sql), puis tout accès base
 * se fait dans `withOrganization(organizationId, …)`. Les effets de bord
 * (finalisation, files) s'exécutent hors transaction.
 */
@Injectable()
export class PublicSigningService {
  private readonly logger = new Logger(PublicSigningService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(QueueService) private readonly queues: QueueService,
    @Inject(FinalizationService) private readonly finalization: FinalizationService,
    @Inject(WebhookEventsService) private readonly webhookEvents: WebhookEventsService,
  ) {}

  async exchangeToken(token: string) {
    const invalid = () =>
      new UnauthorizedException({
        code: 'INVALID_TOKEN',
        message: 'Invalid or expired signing token',
      });
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const [match] = await this.prisma.$queryRaw<
      Array<{ id: string; organization_id: string }>
    >`SELECT id, organization_id FROM auth_recipient_session_by_token_hash(${tokenHash})`;
    if (!match) throw invalid();

    const session = await this.prisma.withOrganization(match.organization_id, async (tx) => {
      const found = await tx.recipientSession.findFirst({
        where: {
          id: match.id,
          tokenHash,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        include: SESSION_INCLUDE,
      });
      if (!found) return null;
      // Le lien d'invitation ouvre toujours la même session : chaque échange du
      // jeton annule la vérification et le secret d'accès en cours.
      if (
        (found.otpVerified || found.otpAccessHash) &&
        organizationRequiresOtp(found.recipient.signatureRequest.organization.settings)
      ) {
        await tx.recipientSession.update({
          where: { id: found.id },
          data: { otpVerified: false, otpAccessHash: null },
        });
        found.otpVerified = false;
        found.otpAccessHash = null;
      }
      return found;
    });
    if (!session) throw invalid();
    return {
      session_id: session.id,
      recipient_id: session.recipientId,
      request_id: session.recipient.signatureRequestId,
      otp_required: otpPending(session),
      locale: session.recipient.locale,
      ordering: session.recipient.signatureRequest.ordering,
    };
  }

  async requestOtp(sessionId: string) {
    const organizationId = await this.sessionOrganization(sessionId);
    const otp = String(randomInt(100000, 999999));
    const otpHash = await argon2.hash(otp);
    const session = await this.prisma.withOrganization(organizationId, async (tx) => {
      const s = await this.loadSession(tx, sessionId);
      await this.assertSigningTurn(tx, s);
      await tx.recipientSession.update({
        where: { id: sessionId },
        data: {
          otpHash,
          otpExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
          otpVerified: false,
          otpAccessHash: null,
          otpAttempts: 0,
        },
      });
      return s;
    });
    await this.queues.enqueue(
      'email',
      'otp',
      {
        recipientId: session.recipientId,
        email: session.recipient.email,
        locale: normalizeLocale(session.recipient.locale),
        organizationName: session.recipient.signatureRequest.organization.name,
        otp,
      },
      // Identifiant de job journalisé par le worker : pas l'identifiant de
      // session, qui donne accès au portail une fois l'OTP vérifié.
      `otp_${session.recipientId}_${Date.now()}`,
    );
    return { sent: true };
  }

  async verifyOtp(sessionId: string, otp: string) {
    const organizationId = await this.sessionOrganization(sessionId);
    const session = await this.prisma.withOrganization(organizationId, (tx) =>
      this.loadSession(tx, sessionId),
    );
    if (!session.otpHash || !session.otpExpiresAt || session.otpExpiresAt < new Date()) {
      if (!session.otpHash && session.otpAttempts >= MAX_OTP_ATTEMPTS) throw otpLocked();
      throw new BadRequestException({
        code: 'OTP_EXPIRED',
        message: 'OTP expired or not requested',
      });
    }
    // Réservation atomique de la tentative AVANT la vérification : au plus
    // MAX_OTP_ATTEMPTS réservations par code, même sous requêtes concurrentes.
    const reserved = await this.prisma.withOrganization(organizationId, (tx) =>
      tx.$queryRaw<Array<{ otp_attempts: number; otp_hash: string }>>`
        UPDATE recipient_session
           SET otp_attempts = otp_attempts + 1
         WHERE id = ${sessionId}::uuid
           AND otp_hash IS NOT NULL
           AND otp_expires_at > now()
           AND otp_attempts < ${MAX_OTP_ATTEMPTS}
        RETURNING otp_attempts, otp_hash`,
    );
    if (reserved.length === 0) throw otpLocked();
    const { otp_attempts: attempts, otp_hash: hash } = reserved[0];

    const ok = await argon2.verify(hash, otp);
    if (!ok) {
      if (attempts >= MAX_OTP_ATTEMPTS) {
        await this.prisma.withOrganization(organizationId, (tx) =>
          tx.recipientSession.updateMany({
            where: { id: sessionId },
            data: { otpHash: null },
          }),
        );
        throw otpLocked();
      }
      throw new UnauthorizedException({
        code: 'OTP_INVALID',
        message: 'Invalid OTP',
      });
    }
    // Secret d'accès (256 bits) remis à qui a vérifié le code ; seul son
    // SHA-256 est stocké. Il remplace tout secret précédent.
    const access = randomBytes(32).toString('base64url');
    // Succès conditionnel : le hash vérifié doit toujours être celui en base.
    const done = await this.prisma.withOrganization(organizationId, (tx) =>
      tx.recipientSession.updateMany({
        where: { id: sessionId, otpHash: hash },
        data: {
          otpVerified: true,
          otpHash: null,
          otpAccessHash: sha256(access).toString('hex'),
        },
      }),
    );
    if (done.count === 0) throw otpLocked();
    return { verified: true, signing_access: access };
  }

  async getRequestView(sessionId: string, access?: string) {
    const organizationId = await this.sessionOrganization(sessionId);
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const session = await this.requireVerified(tx, sessionId, access);
      const req = session.recipient.signatureRequest;
      // « consulté » ne se pose que depuis un état d'attente : un signataire
      // terminé (completed / declined) ou expiré reste tel quel, en lecture seule.
      let recipientStatus: string = session.recipient.status;
      if (
        session.recipient.status === 'pending' ||
        session.recipient.status === 'notified' ||
        session.recipient.status === 'sent'
      ) {
        await tx.recipient.update({
          where: { id: session.recipientId },
          data: { status: 'viewed' },
        });
        recipientStatus = 'viewed';
      }
      if (req.status === 'sent') {
        await this.safeTransition(
          tx,
          req.id,
          req.status as SignatureRequestStatus,
          'in_progress',
        );
      }

      const fields = await tx.requestField.findMany({
        where: {
          signatureRequestId: req.id,
          recipientId: session.recipientId,
        },
        orderBy: [{ page: 'asc' }, { y: 'asc' }],
      });

      return {
        request_id: req.id,
        message: req.message,
        status: req.status,
        ordering: req.ordering,
        recipient: {
          id: session.recipient.id,
          name: session.recipient.name,
          locale: session.recipient.locale,
          status: recipientStatus,
          order_index: session.recipient.orderIndex,
        },
        fields: fields.map((f) => ({
          id: f.id,
          page: f.page,
          x: f.x,
          y: f.y,
          width: f.width,
          height: f.height,
          type: f.type,
          required: f.required,
          role_key: f.roleKey,
          label_i18n_key: f.labelI18nKey,
          filled: Boolean(f.valueRef),
        })),
      };
    });
  }

  /**
   * PDF source de la demande, pour le signataire : mêmes conditions que la vue
   * (tour, OTP, secret d'accès). Renvoie la clé d'objet ; la lecture S3 se
   * fait hors transaction.
   */
  async getDocumentRef(sessionId: string, access?: string) {
    const organizationId = await this.sessionOrganization(sessionId);
    const doc = await this.prisma.withOrganization(organizationId, async (tx) => {
      const session = await this.requireVerified(tx, sessionId, access);
      const req = await tx.signatureRequest.findUniqueOrThrow({
        where: { id: session.recipient.signatureRequestId },
        select: { document: { select: { objectKey: true, originalFilename: true } } },
      });
      return req.document;
    });
    if (!doc) {
      throw new NotFoundException({
        code: 'DOCUMENT_NOT_FOUND',
        message: 'No document attached to this request',
      });
    }
    return { objectKey: doc.objectKey, filename: doc.originalFilename };
  }

  async submitField(sessionId: string, fieldId: string, value: unknown, access?: string) {
    const organizationId = await this.sessionOrganization(sessionId);
    return this.prisma.withOrganization(organizationId, async (tx) => {
      const session = await this.requireVerified(tx, sessionId, access);
      this.assertActionable(session);
      const field = await tx.requestField.findFirst({
        where: {
          id: fieldId,
          recipientId: session.recipientId,
          signatureRequestId: session.recipient.signatureRequestId,
        },
      });
      if (!field) {
        throw new NotFoundException({
          code: 'FIELD_NOT_FOUND',
          message: 'Request field not found for this recipient',
        });
      }
      const valueRef =
        typeof value === 'string'
          ? value
          : value !== undefined && value !== null
            ? JSON.stringify(value)
            : null;
      await tx.requestField.update({
        where: { id: fieldId },
        data: { valueRef },
      });
      return { field_id: fieldId, accepted: true };
    });
  }

  async complete(
    sessionId: string,
    consent: { text: string; version: string },
    access?: string,
  ) {
    const organizationId = await this.sessionOrganization(sessionId);
    const outcome = await this.webhookEvents.transaction(organizationId, async (tx, emit) => {
      const session = await this.requireVerified(tx, sessionId, access);
      const req = session.recipient.signatureRequest;

      // Sérialise les signataires d'une même demande : le second attend le
      // commit du premier et voit son statut (sinon aucun ne calcule allDone).
      await this.lockRequest(tx, req.id);
      const current = await tx.recipient.findUniqueOrThrow({
        where: { id: session.recipientId },
        select: { status: true },
      });
      if (current.status === 'completed') {
        return { idempotent: true as const, refinalize: await this.stuckFinalization(tx, req.id) };
      }
      const lockedReq = await tx.signatureRequest.findUniqueOrThrow({
        where: { id: req.id },
        select: { status: true },
      });
      this.assertActionable({
        ...session,
        recipient: {
          ...session.recipient,
          status: current.status,
          signatureRequest: { ...req, status: lockedReq.status },
        },
      });

      const fields = await tx.requestField.findMany({
        where: {
          signatureRequestId: req.id,
          recipientId: session.recipientId,
          required: true,
        },
      });
      const missing = fields.filter((f) => !f.valueRef);
      if (missing.length > 0) {
        throw new BadRequestException({
          code: 'REQUIRED_FIELDS_MISSING',
          message: 'Required fields must be filled before complete',
          details: { field_ids: missing.map((f) => f.id) },
        });
      }

      // Transition conditionnelle : sous READ COMMITTED, la seconde de deux
      // requêtes concurrentes attend le verrou de ligne puis ne correspond plus.
      const moved = await tx.recipient.updateMany({
        where: { id: session.recipientId, status: { notIn: ['completed', 'declined'] } },
        data: {
          status: 'completed',
          consentText: consent.text,
          consentVersion: consent.version,
          consentedAt: new Date(),
        },
      });
      if (moved.count === 0) {
        const now = await tx.recipient.findUniqueOrThrow({
          where: { id: session.recipientId },
          select: { status: true },
        });
        if (now.status === 'completed') {
          return { idempotent: true as const, refinalize: await this.stuckFinalization(tx, req.id) };
        }
        throw new ConflictException({
          code: 'RECIPIENT_ALREADY_DONE',
          message: 'This recipient has already completed or declined',
        });
      }
      await emit('recipient.completed', {
        request_id: req.id,
        recipient_id: session.recipientId,
      });

      const siblings = await tx.recipient.findMany({
        where: { signatureRequestId: req.id },
        orderBy: { orderIndex: 'asc' },
      });
      const allDone = siblings.every(
        (r) =>
          r.id === session.recipientId ||
          r.status === 'completed' ||
          r.status === 'declined',
      );

      let nextInvitation: Record<string, unknown> | undefined;
      if (allDone) {
        const fresh = await tx.signatureRequest.findUniqueOrThrow({
          where: { id: req.id },
        });
        await this.safeTransition(
          tx,
          req.id,
          fresh.status as SignatureRequestStatus,
          'finalizing',
        );
      } else if (req.ordering === 'sequential') {
        // Tour du suivant : nouveau jeton (le jeton brut n'existe qu'à l'envoi,
        // seul son hash est stocké) et email préparé dans cette transaction.
        const next = siblings.find(
          (r) =>
            r.id !== session.recipientId &&
            r.status !== 'completed' &&
            r.status !== 'declined',
        );
        if (next) {
          const token = await rotateSigningToken(tx, {
            organizationId,
            recipientId: next.id,
            expiresAt: req.expiresAt,
          });
          nextInvitation = await signerEmailJob(tx, {
            organizationId,
            requestId: req.id,
            recipientId: next.id,
            token,
          });
        }
      }
      return {
        idempotent: false as const,
        requestId: req.id,
        recipientId: session.recipientId,
        allDone,
        nextInvitation,
      };
    });

    if (outcome.idempotent) {
      // Rejeu après une finalisation interrompue (ex. S3 indisponible) : la
      // demande est restée `finalizing` sans PDF signé ni preuve -> reprise.
      if (outcome.refinalize) {
        await this.finalization.finalize(organizationId, outcome.refinalize);
      }
      return { completed: true, idempotent: true };
    }
    const { requestId } = outcome;

    if (outcome.allDone) {
      // Finalisation synchrone (PDF signé, `completed`, webhook, preuve) ; en
      // cas d'échec, rejouer `complete` ou `finalize-request` (RUNBOOK §20).
      await this.finalization.finalize(organizationId, requestId);
    } else if (outcome.nextInvitation) {
      const next = outcome.nextInvitation;
      try {
        await this.queues.enqueue(
          'email',
          'invitation',
          next,
          `invite_next_${String(next.recipientId)}`,
        );
      } catch (err) {
        // Signature validée : ne pas la faire échouer. Relance possible (remind).
        this.logger.error(
          `next signer invitation enqueue failed request=${requestId} recipient=${String(next.recipientId)}: ${(err as Error).message}`,
        );
      }
    }

    return { completed: true };
  }

  async decline(sessionId: string, reason?: string, access?: string) {
    const organizationId = await this.sessionOrganization(sessionId);
    await this.webhookEvents.transaction(organizationId, async (tx, emit) => {
      const session = await this.requireVerified(tx, sessionId, access);
      const req0 = session.recipient.signatureRequest;
      await this.lockRequest(tx, req0.id);
      const lockedReq = await tx.signatureRequest.findUniqueOrThrow({
        where: { id: req0.id },
        select: { status: true },
      });
      const current = await tx.recipient.findUniqueOrThrow({
        where: { id: session.recipientId },
        select: { status: true },
      });
      this.assertActionable({
        ...session,
        recipient: {
          ...session.recipient,
          status: current.status,
          signatureRequest: { ...req0, status: lockedReq.status },
        },
      });
      const req = { ...req0, status: lockedReq.status };
      const moved = await tx.recipient.updateMany({
        where: { id: session.recipientId, status: { notIn: ['completed', 'declined'] } },
        data: { status: 'declined', declineReason: reason },
      });
      if (moved.count === 0) {
        throw new ConflictException({
          code: 'RECIPIENT_ALREADY_DONE',
          message: 'This recipient has already completed or declined',
        });
      }
      const declined = await this.safeTransition(
        tx,
        req.id,
        req.status as SignatureRequestStatus,
        'declined',
      );
      if (declined) {
        await emit('request.declined', {
          request_id: req.id,
          recipient_id: session.recipientId,
        });
      }
    });
    return { declined: true };
  }

  /**
   * Organisation d'une session publique active (non révoquée, non expirée),
   * via la fonction SECURITY DEFINER `auth_recipient_session_by_id`.
   */
  private async sessionOrganization(sessionId: string): Promise<string> {
    if (!UUID_RE.test(sessionId)) throw sessionNotFound();
    const [row] = await this.prisma.$queryRaw<Array<{ organization_id: string }>>`
      SELECT organization_id FROM auth_recipient_session_by_id(${sessionId}::uuid)`;
    if (!row) throw sessionNotFound();
    return row.organization_id;
  }

  private async assertSigningTurn(
    tx: Tx,
    session: Awaited<ReturnType<PublicSigningService['loadSession']>>,
  ) {
    const req = session.recipient.signatureRequest;
    if (req.ordering !== 'sequential') return;

    const siblings = await tx.recipient.findMany({
      where: { signatureRequestId: req.id },
      orderBy: { orderIndex: 'asc' },
    });

    for (const sibling of siblings) {
      if (sibling.id === session.recipientId) return;
      if (sibling.status !== 'completed' && sibling.status !== 'declined') {
        throw new ForbiddenException({
          code: 'SIGNER_OUT_OF_ORDER',
          message: 'Waiting for a previous signer to complete',
          details: {
            waiting_on_recipient_id: sibling.id,
            order_index: sibling.orderIndex,
          },
        });
      }
    }
  }

  /**
   * Demande dont tous les destinataires ont signé mais qui n'est pas terminée
   * (finalisation interrompue) : renvoie son identifiant, sinon `undefined`.
   * Appelée sous le verrou de la demande.
   */
  private async stuckFinalization(tx: Tx, requestId: string): Promise<string | undefined> {
    const req = await tx.signatureRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: { status: true, recipients: { select: { status: true } } },
    });
    const open = ['sent', 'in_progress', 'finalizing', 'finalization_failed'];
    if (!open.includes(req.status)) return undefined;
    return req.recipients.every((r) => r.status === 'completed') ? requestId : undefined;
  }

  /** Verrou de ligne sur la demande (jusqu'à la fin de la transaction). */
  private async lockRequest(tx: Tx, requestId: string) {
    await tx.$queryRaw`SELECT id FROM signature_request WHERE id = ${requestId}::uuid FOR UPDATE`;
  }

  /**
   * Écriture refusée (409) si le signataire a déjà terminé ou si la demande
   * n'est plus ouverte (`sent` / `in_progress`). Appelée après `requireVerified`.
   */
  private assertActionable(session: Awaited<ReturnType<PublicSigningService['loadSession']>>) {
    if (isRecipientDone(session.recipient.status)) {
      throw new ConflictException({
        code: 'RECIPIENT_ALREADY_DONE',
        message: 'This recipient has already completed or declined',
      });
    }
    const status = session.recipient.signatureRequest.status;
    if (status !== 'sent' && status !== 'in_progress') {
      throw new ConflictException({
        code: 'REQUEST_NOT_OPEN',
        message: 'The signature request is no longer open',
      });
    }
  }

  private async loadSession(tx: Tx, sessionId: string) {
    const session = await tx.recipientSession.findUnique({
      where: { id: sessionId },
      include: SESSION_INCLUDE,
    });
    if (!session || session.revokedAt || session.expiresAt < new Date()) {
      throw sessionNotFound();
    }
    return session;
  }

  /**
   * Préalable de toute action de signature (consultation, champs, complete,
   * refus) : tour du signataire (ordre séquentiel), puis OTP vérifié quand la
   * session l'exige (`otp_required` renvoyé au portail), prouvé par le secret
   * d'accès de `otp/verify` (en-tête `X-Signing-Access`). Secret absent, faux
   * ou périmé : même réponse `OTP_REQUIRED` (le portail redemande un code).
   * Le tour passe d'abord : un signataire qui doit attendre ne peut de toute
   * façon pas recevoir d'OTP.
   */
  private async requireVerified(tx: Tx, sessionId: string, access?: string) {
    const session = await this.loadSession(tx, sessionId);
    await this.assertSigningTurn(tx, session);
    if (otpPending(session, access)) {
      throw new ForbiddenException({
        code: 'OTP_REQUIRED',
        message: 'Email verification code required',
      });
    }
    return session;
  }

  private async safeTransition(
    tx: Tx,
    requestId: string,
    from: SignatureRequestStatus,
    to: SignatureRequestStatus,
  ): Promise<boolean> {
    try {
      assertTransition(from, to);
    } catch {
      return false;
    }
    const last = await tx.signatureEvent.findFirst({
      where: { signatureRequestId: requestId },
      orderBy: { occurredAt: 'desc' },
    });
    const prevHash = last?.eventHash ?? '0'.repeat(64);
    const payload = { type: `status.${to}`, from, to };
    const eventHash = hashChainedEvent(prevHash, payload);
    await tx.signatureRequest.update({
      where: { id: requestId },
      data: { status: to },
    });
    const req = await tx.signatureRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: { organizationId: true },
    });
    await tx.signatureEvent.create({
      data: {
        organizationId: req.organizationId,
        signatureRequestId: requestId,
        type: payload.type,
        actorType: 'recipient',
        metadata: payload,
        prevHash,
        eventHash,
      },
    });
    return true;
  }
}
