import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { config } from 'dotenv';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { QueueService } from '../src/queue/queue.service';
import { FinalizationService } from '../src/pdf-signing/finalization.service';
import { WebhookEventsService } from '../src/webhooks/webhook-events.service';
import { RequestsService } from '../src/requests/requests.service';
import { PublicSigningService } from '../src/public-signing/public-signing.service';

/**
 * C2 : en ordre séquentiel, le signataire suivant reçoit un email avec un lien
 * valable quand vient son tour ; la relance envoie un lien (nouveau jeton) au
 * seul destinataire dont c'est le tour. Rôle runtime `gopaas_sign_app`.
 */

const RUN = `inv${Date.now()}`;
const prisma = new PrismaService(ownerDb());
const RUNTIME_URL =
  'postgresql://gopaas_sign_app:gopaas_sign_app_dev@localhost:5432/gopaas_sign?schema=public';
const runtime = new PrismaService({ datasources: { db: { url: RUNTIME_URL } } });

const jobs: Array<{ queue: string; name: string; data: Record<string, unknown> }> = [];
const queues = {
  enqueue: async (queue: string, name: string, data: Record<string, unknown>) => {
    jobs.push({ queue, name, data });
    return 'job';
  },
} as unknown as QueueService;
const finalization = { finalize: async () => ({}) } as unknown as FinalizationService;
const webhookEvents = new WebhookEventsService(runtime, queues);
const requests = new RequestsService(runtime, queues, webhookEvents);
const portal = new PublicSigningService(runtime, queues, finalization, webhookEvents);

let orgId: string;
let userId: string;
let documentId: string;

const CONSENT = { text: 'Je consens.', version: '2026-01' };

function tokenOf(link: unknown): string {
  const m = /\/sign\/([A-Za-z0-9_-]{43})$/.exec(String(link));
  expect(m, `lien ${String(link)}`).toBeTruthy();
  return m![1];
}

function emailJobs(name: string, recipientId: string) {
  return jobs.filter(
    (j) => j.queue === 'email' && j.name === name && j.data.recipientId === recipientId,
  );
}

async function createRequest(ordering: 'parallel' | 'sequential') {
  const created = await requests.create(orgId, userId, {
    document_id: documentId,
    ordering,
    message: 'Merci de signer le devis.',
    recipients: [
      { name: 'Alice', email: `${RUN}-a-${ordering}@inv.test`, locale: 'de', order_index: 1 },
      { name: 'Bob', email: `${RUN}-b-${ordering}@inv.test`, locale: 'it', order_index: 2 },
    ],
  });
  const [a, b] = [...created.recipients].sort((x, y) => x.orderIndex - y.orderIndex);
  return { requestId: created.id, a, b };
}

beforeAll(async () => {
  await prisma.$connect();
  await runtime.$connect();
  const org = await prisma.organization.create({
    data: { name: `Org ${RUN}`, settings: { otp_required: false } },
  });
  orgId = org.id;
  const u = await prisma.user.create({ data: { email: `${RUN}@inv.test`, passwordHash: 'x' } });
  userId = u.id;
  const doc = await prisma.document.create({
    data: {
      organizationId: orgId,
      objectKey: `org/${orgId}/documents/devis.pdf`,
      sha256: 'a'.repeat(64),
      sizeBytes: BigInt(10),
      originalFilename: 'devis-2026.pdf',
    },
  });
  documentId = doc.id;
});

afterAll(async () => {
  await prisma
    .$executeRawUnsafe(`DELETE FROM signature_event WHERE organization_id = '${orgId}'::uuid`)
    .catch(() => undefined);
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } }).catch(() => undefined);
  await runtime.$disconnect();
  await prisma.$disconnect();
});

describe('séquentiel : invitation du signataire suivant', () => {
  it('à la signature de A, B reçoit un email avec son lien ; le jeton remis à l’envoi est remplacé', async () => {
    const { requestId, a, b } = await createRequest('sequential');
    const sent = await requests.send(orgId, requestId);

    const first = emailJobs('invitation', a.id);
    expect(first).toHaveLength(1);
    expect(first[0].data).toMatchObject({
      email: a.email,
      locale: 'de',
      name: 'Alice',
      organizationName: `Org ${RUN}`,
      documentTitle: 'devis-2026.pdf',
      message: 'Merci de signer le devis.',
    });
    expect(emailJobs('invitation', b.id)).toHaveLength(0);

    const sessionA = await portal.exchangeToken(tokenOf(first[0].data.link));
    expect(sessionA.recipient_id).toBe(a.id);
    await portal.complete(sessionA.session_id, CONSENT);

    const next = emailJobs('invitation', b.id);
    expect(next).toHaveLength(1);
    expect(next[0].data).toMatchObject({ email: b.email, locale: 'it', name: 'Bob' });
    const sessionB = await portal.exchangeToken(tokenOf(next[0].data.link));
    expect(sessionB.recipient_id).toBe(b.id);

    // Jeton de B remis par `send` : remplacé par celui de l'email.
    const tokenFromSend = sent.invitation_tokens.find((t) => t.recipient_id === b.id)!.token;
    await expect(portal.exchangeToken(tokenFromSend)).rejects.toMatchObject({
      response: { code: 'INVALID_TOKEN' },
    });
  });
});

describe('relance', () => {
  it('séquentiel : seul le destinataire dont c’est le tour, avec un nouveau lien valable', async () => {
    const { requestId, a, b } = await createRequest('sequential');
    await requests.send(orgId, requestId);
    const invited = tokenOf(emailJobs('invitation', a.id)[0].data.link);

    await requests.remind(orgId, requestId);
    const reminders = emailJobs('remind', a.id);
    expect(reminders).toHaveLength(1);
    expect(reminders[0].data).toMatchObject({ email: a.email, locale: 'de' });
    expect(emailJobs('remind', b.id)).toHaveLength(0);

    const session = await portal.exchangeToken(tokenOf(reminders[0].data.link));
    expect(session.recipient_id).toBe(a.id);
    await expect(portal.exchangeToken(invited)).rejects.toMatchObject({
      response: { code: 'INVALID_TOKEN' },
    });
  });

  it('parallèle : tous les destinataires non terminés, pas ceux qui ont signé', async () => {
    const { requestId, a, b } = await createRequest('parallel');
    await requests.send(orgId, requestId);
    const sessionA = await portal.exchangeToken(
      tokenOf(emailJobs('invitation', a.id)[0].data.link),
    );
    await portal.complete(sessionA.session_id, CONSENT);

    await requests.remind(orgId, requestId);
    expect(emailJobs('remind', a.id)).toHaveLength(0);
    const rb = emailJobs('remind', b.id);
    expect(rb).toHaveLength(1);
    expect((await portal.exchangeToken(tokenOf(rb[0].data.link))).recipient_id).toBe(b.id);
  });

  it('demande non envoyée -> 409 REQUEST_NOT_OPEN', async () => {
    const { requestId } = await createRequest('parallel');
    await expect(requests.remind(orgId, requestId)).rejects.toMatchObject({
      response: { code: 'REQUEST_NOT_OPEN' },
    });
  });
});

describe('liens régénérés : expiration', () => {
  const DAY = 86_400_000;
  /** Vieillit la session comme si elle avait été créée il y a 20 jours (TTL 14 j). */
  const age = (recipientId: string) =>
    prisma.recipientSession.updateMany({
      where: { recipientId },
      data: { expiresAt: new Date(Date.now() - 6 * DAY) },
    });

  it('tour du suivant après 20 jours : le nouveau lien s’échange', async () => {
    const { requestId, a, b } = await createRequest('sequential');
    await requests.send(orgId, requestId);
    const sessionA = await portal.exchangeToken(
      tokenOf(emailJobs('invitation', a.id)[0].data.link),
    );
    await age(b.id);
    await portal.complete(sessionA.session_id, CONSENT);
    const next = emailJobs('invitation', b.id);
    expect((await portal.exchangeToken(tokenOf(next[0].data.link))).recipient_id).toBe(b.id);
  });

  it('relance après 20 jours : le nouveau lien s’échange', async () => {
    const { requestId, a } = await createRequest('sequential');
    await requests.send(orgId, requestId);
    await age(a.id);
    await requests.remind(orgId, requestId);
    const link = tokenOf(emailJobs('remind', a.id)[0].data.link);
    expect((await portal.exchangeToken(link)).recipient_id).toBe(a.id);
  });

  it('expiration explicite de la demande : conservée, et relance après échéance refusée (409 REQUEST_EXPIRED)', async () => {
    const created = await requests.create(orgId, userId, {
      document_id: documentId,
      ordering: 'parallel',
      expires_at: new Date(Date.now() + 5 * DAY).toISOString(),
      recipients: [{ name: 'Carl', email: `${RUN}-c@inv.test`, order_index: 1 }],
    });
    const c = created.recipients[0];
    await requests.send(orgId, created.id);
    await requests.remind(orgId, created.id);
    const sess = await prisma.recipientSession.findFirstOrThrow({ where: { recipientId: c.id } });
    const req = await prisma.signatureRequest.findUniqueOrThrow({ where: { id: created.id } });
    expect(sess.expiresAt.getTime()).toBe(req.expiresAt!.getTime());

    await prisma.signatureRequest.update({
      where: { id: created.id },
      data: { expiresAt: new Date(Date.now() - DAY) },
    });
    await expect(requests.remind(orgId, created.id)).rejects.toMatchObject({
      response: { code: 'REQUEST_EXPIRED' },
    });
  });
});

