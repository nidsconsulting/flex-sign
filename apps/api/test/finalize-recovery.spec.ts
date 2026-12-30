import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { config } from 'dotenv';
import { PDFDocument } from 'pdf-lib';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { QueueService } from '../src/queue/queue.service';
import { S3StorageService } from '../src/storage/s3-storage.service';
import { EvidenceService } from '../src/evidence/evidence.service';
import { VisualPdfSigningProvider } from '../src/pdf-signing/visual-pdf-signing.provider';
import { FinalizationService } from '../src/pdf-signing/finalization.service';
import { WebhookEventsService } from '../src/webhooks/webhook-events.service';
import { PublicSigningService } from '../src/public-signing/public-signing.service';
import { runFinalizeRequestCli } from '../src/cli/finalize-request';

/**
 * I1 : un échec transitoire de la finalisation (S3) ne bloque plus la demande
 * en `finalizing` : le rejeu de `complete` (ou la CLI `finalize-request`)
 * finalise, avec un seul `pdf.finalized` et un seul `request.completed`.
 */

const RUN = `fin${Date.now()}`;
const prisma = new PrismaService(ownerDb());
const RUNTIME_URL =
  'postgresql://gopaas_sign_app:gopaas_sign_app_dev@localhost:5432/gopaas_sign?schema=public';
const runtime = new PrismaService({ datasources: { db: { url: RUNTIME_URL } } });

const objects = new Map<string, Buffer>();
let failSignedPuts = 0;
const real = new S3StorageService();
const storage = {
  buildSignedKey: real.buildSignedKey.bind(real),
  buildEvidenceKey: real.buildEvidenceKey.bind(real),
  putObject: async (key: string, body: Buffer) => {
    if (key.includes('/signed/') && failSignedPuts > 0) {
      failSignedPuts -= 1;
      throw new Error('S3 503 SlowDown (simulé)');
    }
    objects.set(key, Buffer.from(body));
  },
  getObjectBuffer: async (key: string) => {
    const b = objects.get(key);
    if (!b) throw new Error(`NoSuchKey ${key}`);
    return b;
  },
} as unknown as S3StorageService;

const queues = { enqueue: async () => 'job' } as unknown as QueueService;
const webhookEvents = new WebhookEventsService(runtime, queues);
const evidence = new EvidenceService(runtime, storage);
const finalization = new FinalizationService(
  runtime,
  storage,
  new VisualPdfSigningProvider(),
  evidence,
  webhookEvents,
);
const portal = new PublicSigningService(runtime, queues, finalization, webhookEvents);

const orgIds: string[] = [];
let userId: string;
const CONSENT = { text: 'Je consens.', version: '2026-01' };

async function seed() {
  const org = await prisma.organization.create({
    data: { name: `Org ${RUN} ${orgIds.length}`, settings: { otp_required: false } },
  });
  orgIds.push(org.id);
  await prisma.webhookEndpoint.create({
    data: {
      organizationId: org.id,
      url: 'https://hooks.example.com/fin',
      secretHash: 'x',
      secretHint: 'whsec_x',
    },
  });
  const pdfDoc = await PDFDocument.create();
  pdfDoc.addPage([612, 792]);
  const pdf = Buffer.from(await pdfDoc.save());
  const key = `org/${org.id}/documents/${RUN}-${orgIds.length}.pdf`;
  objects.set(key, pdf);
  const doc = await prisma.document.create({
    data: {
      organizationId: org.id,
      objectKey: key,
      sha256: createHash('sha256').update(pdf).digest('hex'),
      sizeBytes: BigInt(pdf.length),
      originalFilename: 'devis.pdf',
    },
  });
  const req = await prisma.signatureRequest.create({
    data: {
      organizationId: org.id,
      createdBy: userId,
      status: 'sent',
      ordering: 'parallel',
      documentId: doc.id,
    },
  });
  const r = await prisma.recipient.create({
    data: {
      organizationId: org.id,
      signatureRequestId: req.id,
      name: 'Alice',
      email: `${RUN}-${orgIds.length}@fin.test`,
      orderIndex: 1,
      status: 'sent',
    },
  });
  const s = await prisma.recipientSession.create({
    data: {
      organizationId: org.id,
      recipientId: r.id,
      tokenHash: randomBytes(16).toString('hex'),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  return { orgId: org.id, requestId: req.id, sessionId: s.id };
}

const status = async (id: string) =>
  (await prisma.signatureRequest.findUniqueOrThrow({ where: { id } })).status;
const count = (organizationId: string, where: Record<string, unknown>) =>
  prisma.signatureEvent.count({ where: { organizationId, ...where } });

beforeAll(async () => {
  await prisma.$connect();
  await runtime.$connect();
  const u = await prisma.user.create({ data: { email: `${RUN}@fin.test`, passwordHash: 'x' } });
  userId = u.id;
});

afterAll(async () => {
  for (const id of orgIds) {
    await prisma
      .$executeRawUnsafe(`DELETE FROM evidence_package WHERE organization_id = '${id}'::uuid`)
      .catch(() => undefined);
    await prisma
      .$executeRawUnsafe(`DELETE FROM signature_event WHERE organization_id = '${id}'::uuid`)
      .catch(() => undefined);
  }
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } }).catch(() => undefined);
  await runtime.$disconnect();
  await prisma.$disconnect();
});

describe('reprise de la finalisation', () => {
  it('échec S3 à la dernière signature, puis rejeu de complete -> completed, preuve, un seul webhook', async () => {
    const { orgId, requestId, sessionId } = await seed();
    await portal.getRequestView(sessionId); // parcours réel : sent -> in_progress
    failSignedPuts = 1;
    await expect(portal.complete(sessionId, CONSENT)).rejects.toThrow(/SlowDown/);
    expect(await status(requestId)).toBe('finalizing');

    const replay = await portal.complete(sessionId, CONSENT);
    expect(replay).toMatchObject({ completed: true, idempotent: true });
    expect(await status(requestId)).toBe('completed');
    expect(await prisma.evidencePackage.count({ where: { signatureRequestId: requestId } })).toBe(1);
    expect(await count(orgId, { type: 'pdf.finalized' })).toBe(1);
    expect(
      await prisma.webhookDelivery.count({
        where: { organizationId: orgId, eventType: 'request.completed' },
      }),
    ).toBe(1);

    // Rejeu suivant : rien de plus.
    await portal.complete(sessionId, CONSENT);
    expect(await count(orgId, { type: 'pdf.finalized' })).toBe(1);
  });

  it('finalisations concurrentes : un seul pdf.finalized', async () => {
    const { orgId, requestId, sessionId } = await seed();
    failSignedPuts = 1;
    await expect(portal.complete(sessionId, CONSENT)).rejects.toThrow();
    await Promise.all([
      finalization.finalize(orgId, requestId),
      finalization.finalize(orgId, requestId),
    ]);
    expect(await status(requestId)).toBe('completed');
    expect(await count(orgId, { type: 'pdf.finalized' })).toBe(1);
    expect(await count(orgId, { type: 'status.completed' })).toBe(1);
  });

  it('CLI finalize-request : demande bloquée en finalizing -> completed', async () => {
    const { requestId, sessionId } = await seed();
    failSignedPuts = 1;
    await expect(portal.complete(sessionId, CONSENT)).rejects.toThrow();
    const out: string[] = [];
    const err: string[] = [];
    const io = { out: (l: string) => out.push(l), err: (l: string) => err.push(l) };
    const deps = { prisma, finalize: finalization.finalize.bind(finalization) };

    expect(await runFinalizeRequestCli(deps, ['pas-un-uuid'], io)).toBe(1);
    expect(err.join('\n')).toMatch(/Usage/);

    expect(await runFinalizeRequestCli(deps, [requestId], io)).toBe(0);
    expect(await status(requestId)).toBe('completed');
    expect(out.join('\n')).toMatch(/completed/);

    // Idempotent : seconde exécution sans effet.
    expect(await runFinalizeRequestCli(deps, [requestId], io)).toBe(0);
  });

  it('garde-fou : refuse une demande non entièrement signée, sans aucune écriture', async () => {
    for (const st of ['sent', 'in_progress'] as const) {
      const { orgId, requestId } = await seed();
      await prisma.signatureRequest.update({ where: { id: requestId }, data: { status: st } });
      const first = await prisma.recipient.findFirstOrThrow({ where: { signatureRequestId: requestId } });
      await prisma.recipient.update({ where: { id: first.id }, data: { status: 'completed' } });
      await prisma.recipient.create({
        data: {
          organizationId: orgId,
          signatureRequestId: requestId,
          name: 'Bob',
          email: `${RUN}-bob-${st}@fin.test`,
          orderIndex: 2,
          status: 'sent',
        },
      });
      const objectsBefore = objects.size;

      await expect(finalization.finalize(orgId, requestId)).rejects.toMatchObject({
        response: { code: 'REQUEST_NOT_FULLY_SIGNED' },
        status: 409,
      });
      expect(await status(requestId)).toBe(st);
      expect(await count(orgId, {})).toBe(0);
      expect(objects.size).toBe(objectsBefore);
      expect(await prisma.webhookDelivery.count({ where: { organizationId: orgId } })).toBe(0);
      expect(await prisma.evidencePackage.count({ where: { signatureRequestId: requestId } })).toBe(0);

      // CLI : code de sortie non nul, message explicite.
      const err: string[] = [];
      const io = { out: () => undefined, err: (l: string) => err.push(l) };
      const deps = { prisma, finalize: finalization.finalize.bind(finalization) };
      expect(await runFinalizeRequestCli(deps, [requestId], io)).toBe(1);
      expect(err.join('\n')).toMatch(/REQUEST_NOT_FULLY_SIGNED/);
      expect(await status(requestId)).toBe(st);
    }
  });
});
