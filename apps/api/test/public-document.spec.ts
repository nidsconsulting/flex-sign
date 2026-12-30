import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { config } from 'dotenv';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { QueueService } from '../src/queue/queue.service';
import { FinalizationService } from '../src/pdf-signing/finalization.service';
import { WebhookEventsService } from '../src/webhooks/webhook-events.service';
import { S3StorageService } from '../src/storage/s3-storage.service';
import { PublicSigningService } from '../src/public-signing/public-signing.service';
import { PublicDocumentController } from '../src/public-signing/public-document.controller';
import { configureApp } from '../src/bootstrap/configure-app';

/**
 * C1 : le signataire consulte le PDF source, sous les mêmes conditions que la
 * vue de la demande (tour, OTP, secret `X-Signing-Access`). Rôle runtime.
 */

const RUN = `pdoc${Date.now()}`;
const prisma = new PrismaService(ownerDb());
const RUNTIME_URL =
  'postgresql://gopaas_sign_app:gopaas_sign_app_dev@localhost:5432/gopaas_sign?schema=public';
const runtime = new PrismaService({ datasources: { db: { url: RUNTIME_URL } } });

const PDF = Buffer.from('%PDF-1.4\n% source du devis\n%%EOF\n');
const objects = new Map<string, Buffer>();
const storage = {
  getObjectBuffer: async (key: string) => {
    const b = objects.get(key);
    if (!b) throw new Error(`no object ${key}`);
    return b;
  },
};
const queues = { enqueue: async () => 'job' } as unknown as QueueService;

let app: INestApplication;
let base: string;
let orgId: string;
let sessionA: string;
let sessionB: string;
const ACCESS = randomBytes(32).toString('base64url');

async function get(path: string, access?: string) {
  const res = await fetch(base + path, {
    headers: access ? { 'x-signing-access': access } : {},
  });
  return res;
}

beforeAll(async () => {
  await prisma.$connect();
  await runtime.$connect();
  const org = await prisma.organization.create({ data: { name: `Org ${RUN}` } }); // OTP exigé
  orgId = org.id;
  const u = await prisma.user.create({ data: { email: `${RUN}@pdoc.test`, passwordHash: 'x' } });
  const key = `org/${orgId}/documents/${RUN}.pdf`;
  objects.set(key, PDF);
  const doc = await prisma.document.create({
    data: {
      organizationId: orgId,
      objectKey: key,
      sha256: createHash('sha256').update(PDF).digest('hex'),
      sizeBytes: BigInt(PDF.length),
      originalFilename: 'devis-42.pdf',
    },
  });
  const req = await prisma.signatureRequest.create({
    data: {
      organizationId: orgId,
      createdBy: u.id,
      status: 'sent',
      ordering: 'sequential',
      documentId: doc.id,
    },
  });
  const sessions: string[] = [];
  for (const i of [0, 1]) {
    const r = await prisma.recipient.create({
      data: {
        organizationId: orgId,
        signatureRequestId: req.id,
        name: `S${i}`,
        email: `${RUN}-${i}@pdoc.test`,
        orderIndex: i,
        status: 'sent',
      },
    });
    const s = await prisma.recipientSession.create({
      data: {
        organizationId: orgId,
        recipientId: r.id,
        tokenHash: randomBytes(16).toString('hex'),
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    sessions.push(s.id);
  }
  [sessionA, sessionB] = sessions;

  const mod = await Test.createTestingModule({
    controllers: [PublicDocumentController],
    providers: [
      { provide: PrismaService, useValue: runtime },
      { provide: QueueService, useValue: queues },
      { provide: FinalizationService, useValue: {} },
      { provide: S3StorageService, useValue: storage },
      WebhookEventsService,
      PublicSigningService,
    ],
  }).compile();
  app = mod.createNestApplication();
  configureApp(app, { NODE_ENV: 'test' } as NodeJS.ProcessEnv);
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost') + '/api/v1';
}, 60_000);

afterAll(async () => {
  await app?.close();
  await prisma.organization.deleteMany({ where: { id: orgId } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } }).catch(() => undefined);
  await runtime.$disconnect();
  await prisma.$disconnect();
});

describe('GET /public/sessions/:id/document', () => {
  it('sans OTP vérifié -> 403 OTP_REQUIRED, aucun octet du PDF', async () => {
    const res = await get(`/public/sessions/${sessionA}/document`);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('OTP_REQUIRED');
  });

  it('secret d’accès faux -> 403 OTP_REQUIRED', async () => {
    await prisma.recipientSession.update({
      where: { id: sessionA },
      data: {
        otpVerified: true,
        otpAccessHash: createHash('sha256').update(ACCESS).digest('hex'),
      },
    });
    const res = await get(`/public/sessions/${sessionA}/document`, 'faux');
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('OTP_REQUIRED');
  });

  it('avec X-Signing-Access -> 200 PDF inline, non mis en cache', async () => {
    const res = await get(`/public/sessions/${sessionA}/document`, ACCESS);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toBe('inline; filename="devis-42.pdf"');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(Buffer.from(await res.arrayBuffer()).equals(PDF)).toBe(true);
  });

  it('signataire suivant avant son tour -> 403 SIGNER_OUT_OF_ORDER', async () => {
    const res = await get(`/public/sessions/${sessionB}/document`, ACCESS);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('SIGNER_OUT_OF_ORDER');
  });

  it('session inconnue -> 404', async () => {
    const res = await get(`/public/sessions/00000000-0000-4000-8000-000000000000/document`);
    expect(res.status).toBe(404);
  });
});
