import { createHash, randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { normalizeLocale } from '../common/utils/normalize-locale';
import { publicBaseUrl } from '../common/utils/public-base-url';

type Tx = Prisma.TransactionClient;

/** Durée d'un lien de signature sans date d'expiration de la demande. */
export const DEFAULT_LINK_TTL_MS = 14 * 86_400_000;

/** Jeton de lien de signature : 256 bits, seul son SHA-256 est stocké. */
export function newSigningToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: createHash('sha256').update(token).digest('hex') };
}

/** Lien du portail signataire (route console `/sign/:token`). */
export function signingLink(token: string): string {
  return `${publicBaseUrl()}/sign/${token}`;
}

/**
 * Nouveau jeton pour le lien du destinataire : remplace celui de sa session
 * (même ligne : une session portail ouverte et son secret d'accès OTP restent
 * valables), crée la session si elle n'existe pas. L'ancien lien cesse de
 * fonctionner. Le jeton brut n'est jamais stocké : il part dans l'email.
 */
export async function rotateSigningToken(
  tx: Tx,
  input: { organizationId: string; recipientId: string; expiresAt: Date | null },
): Promise<string> {
  const { token, tokenHash } = newSigningToken();
  // Sans expiration de demande, le lien régénéré repart pour un TTL complet
  // (sinon un tour ou une relance après J+14 donnerait un lien mort) ; avec une
  // expiration explicite, c'est elle qui fait foi.
  const expiresAt = input.expiresAt ?? new Date(Date.now() + DEFAULT_LINK_TTL_MS);
  const session = await tx.recipientSession.findFirst({
    where: { recipientId: input.recipientId, revokedAt: null },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  if (session) {
    await tx.recipientSession.update({ where: { id: session.id }, data: { tokenHash, expiresAt } });
  } else {
    await tx.recipientSession.create({
      data: {
        organizationId: input.organizationId,
        recipientId: input.recipientId,
        tokenHash,
        expiresAt,
      },
    });
  }
  return token;
}

/**
 * Charge utile d'un email signataire (`invitation` / `remind`) : destinataire,
 * langue, contexte (organisation, document, message de l'expéditeur) et lien.
 * Le lien est scellé avant Redis par QueueService.
 */
export async function signerEmailJob(
  tx: Tx,
  input: { organizationId: string; requestId: string; recipientId: string; token: string },
): Promise<Record<string, unknown>> {
  const recipient = await tx.recipient.findUniqueOrThrow({
    where: { id: input.recipientId },
    select: {
      email: true,
      name: true,
      locale: true,
      signatureRequest: {
        select: {
          message: true,
          document: { select: { originalFilename: true } },
          organization: { select: { name: true } },
        },
      },
    },
  });
  const req = recipient.signatureRequest;
  return {
    organizationId: input.organizationId,
    requestId: input.requestId,
    recipientId: input.recipientId,
    email: recipient.email,
    name: recipient.name,
    locale: normalizeLocale(recipient.locale),
    organizationName: req.organization.name,
    documentTitle: req.document?.originalFilename ?? null,
    message: req.message ?? null,
    link: signingLink(input.token),
  };
}
