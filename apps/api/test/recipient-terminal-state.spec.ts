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
import { PublicSigningService } from '../src/public-signing/public-signing.service';
import { PublicSigningController } from '../src/public-signing/public-signing.controller';
import { configureApp } from '../src/bootstrap/configure-app';

/**
 * Un signataire ayant terminé (completed / declined) ne redevient jamais
 * « consulté » et ne peut plus agir ; `complete` répété est idempotent.
 * API sous le rôle runtime `gopaas_sign_app` (FORCE RLS). L'OTP n'est pas le
 * sujet : les organisations de test ont `settings.otp_required = false`.
 */

const RUN = `term${Date.now()}`;
const prisma = new PrismaService(ownerDb());
const RUNTIME_URL =
  'postgresql://gopaas_sign_app:gopaas_sign_app_dev@localhost:5432/gopaas_sign?schema=public';
const runtime = new PrismaService({ datasources: { db: { url: RUNTIME_URL } } });

const enqueued: Array<{ queue: string; name: string; payload: Record<string, unknown> }> = [];
const finalized: string[] = [];
const queues = {
  enqueue: async (queue: string, name: string, payload: Record<string, unknown>) => {
    enqueued.push({ queue, name, payload });
  },
};
const finalization = {
  finalize: async (_org: string, requestId: string) => {
    finalized.push(requestId);
  },
};

const orgIds: string[] = [];
let userId: string;
let app: INestApplication;
let base: string;

async function call(method: 'GET' | 'POST', path: string, body?: unknown) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : {} };
}

interface Signer {
  recipientId: string;
  fieldId: string;
  sid: string;
}

async function seed(ordering: 'parallel' | 'sequential') {
  const org = await prisma.organization.create({
    data: { name: `Org ${RUN} ${orgIds.length}`, settings: { otp_required: false } },
  });
  orgIds.push(org.id);
  const endpoint = await prisma.webhookEndpoint.create({
    data: {
      organizationId: org.id,
      url: 'https://hooks.example.com/term',
      secretHash: 'x',
      secretHint: 'whsec_x',
      enabled: true,
    },
  });
  const req = await prisma.signatureRequest.create({
    data: { organizationId: org.id, createdBy: userId, status: 'sent', ordering },
  });
  const signers: Signer[] = [];
  for (let i = 0; i < 2; i++) {
    const recipient = await prisma.recipient.create({
      data: {
        organizationId: org.id,
        signatureRequestId: req.id,
        name: `Signataire ${i}`,
        email: `${RUN}-${orgIds.length}-${i}@term.test`,
        orderIndex: i,
        status: 'sent',
      },
    });
    const field = await prisma.requestField.create({
      data: {
        organizationId: org.id,
        signatureRequestId: req.id,
        recipientId: recipient.id,
        page: 1,
        x: 10,
        y: 10 + i * 60,
        width: 100,
        height: 40,
        type: 'signature',
        roleKey: 'signer',
      },
    });
    const token = randomBytes(24).toString('base64url');
    const exchanged = await prisma.recipientSession.create({
      data: {
        organizationId: org.id,
        recipientId: recipient.id,
        tokenHash: createHash('sha256').update(token).digest('hex'),
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });
    signers.push({ recipientId: recipient.id, fieldId: field.id, sid: exchanged.id });
  }
  return { orgId: org.id, endpointId: endpoint.id, requestId: req.id, signers };
}

const CONSENT = { consent_text: 'Je consens.', consent_version: '2026-01' };
const SIG = { value: 'data:image/png;base64,AAAA' };

async function sign(s: Signer) {
  const f = await call('POST', `/public/sessions/${s.sid}/fields/${s.fieldId}`, SIG);
  expect(f.status).toBe(201);
  const c = await call('POST', `/public/sessions/${s.sid}/complete`, CONSENT);
  expect(c.status).toBe(201);
  return c;
}

async function deliveries(orgId: string, type: string) {
  return prisma.webhookDelivery.count({ where: { organizationId: orgId, eventType: type } });
}

beforeAll(async () => {
  await prisma.$connect();
  await runtime.$connect();
  const who = await runtime.$queryRaw<{ u: string }[]>`SELECT current_user AS u`;
  expect(who[0].u).toBe('gopaas_sign_app');
  const u = await prisma.user.create({ data: { email: `${RUN}@term.test`, passwordHash: 'x' } });
  userId = u.id;

  const mod = await Test.createTestingModule({
    controllers: [PublicSigningController],
    providers: [
      { provide: PrismaService, useValue: runtime },
      { provide: QueueService, useValue: queues },
      { provide: FinalizationService, useValue: finalization },
      WebhookEventsService,
      PublicSigningService,
    ],
  }).compile();
  app = mod.createNestApplication();
  configureApp(app, { NODE_ENV: 'test' } as NodeJS.ProcessEnv);
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost') + '/api/v1';
});

afterAll(async () => {
  await app?.close();
  for (const id of orgIds) {
    await prisma
      .$executeRawUnsafe(`DELETE FROM signature_event WHERE organization_id = '${id}'::uuid`)
      .catch(() => undefined);
  }
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } }).catch(() => undefined);
  await runtime.$disconnect();
  await prisma.$disconnect();
});

describe('un signataire terminé reste terminé', () => {
  for (const ordering of ['sequential', 'parallel'] as const) {
    it(`${ordering} : A signe puis rouvre son lien -> reste completed, B signe, la demande se termine`, async () => {
      const { requestId, signers } = await seed(ordering);
      const [a, b] = signers;
      // Parcours réel : le signataire ouvre la demande (passage à in_progress) avant de signer.
      expect((await call('GET', `/public/sessions/${a.sid}/request`)).status).toBe(200);
      await sign(a);

      const reopen = await call('GET', `/public/sessions/${a.sid}/request`);
      expect(reopen.status).toBe(200);
      expect(reopen.json.recipient.status).toBe('completed');
      const rowA = await prisma.recipient.findUniqueOrThrow({ where: { id: a.recipientId } });
      expect(rowA.status).toBe('completed');

      await sign(b);
      const req = await prisma.signatureRequest.findUniqueOrThrow({ where: { id: requestId } });
      expect(req.status).toBe('finalizing');
      expect(finalized).toContain(requestId);
    });
  }

  it('A terminé : décliner et remplir un champ -> 409 RECIPIENT_ALREADY_DONE ; complete idempotent sans second événement ni invitation', async () => {
    const { orgId, requestId, signers } = await seed('sequential');
    const [a, b] = signers;
    await sign(a);
    expect(await deliveries(orgId, 'recipient.completed')).toBe(1);
    const invitesBefore = enqueued.filter(
      (e) => e.name === 'invitation' && e.payload.recipientId === b.recipientId,
    ).length;
    expect(invitesBefore).toBe(1);

    const decline = await call('POST', `/public/sessions/${a.sid}/decline`, { reason: 'x' });
    expect(decline.status).toBe(409);
    expect(decline.json.code).toBe('RECIPIENT_ALREADY_DONE');
    const field = await call('POST', `/public/sessions/${a.sid}/fields/${a.fieldId}`, SIG);
    expect(field.status).toBe(409);
    expect(field.json.code).toBe('RECIPIENT_ALREADY_DONE');

    const again = await call('POST', `/public/sessions/${a.sid}/complete`, CONSENT);
    expect(again.status).toBe(201);
    expect(again.json).toMatchObject({ completed: true, idempotent: true });

    expect(await deliveries(orgId, 'recipient.completed')).toBe(1);
    expect(
      enqueued.filter((e) => e.name === 'invitation' && e.payload.recipientId === b.recipientId)
        .length,
    ).toBe(invitesBefore);
    const rowA = await prisma.recipient.findUniqueOrThrow({ where: { id: a.recipientId } });
    expect(rowA.status).toBe('completed');
    const req = await prisma.signatureRequest.findUniqueOrThrow({ where: { id: requestId } });
    expect(req.status).not.toBe('declined');
  });

  it('deux complete concurrents du même signataire : un seul recipient.completed, une seule invitation', async () => {
    const { orgId, signers } = await seed('sequential');
    const [a, b] = signers;
    expect((await call('GET', `/public/sessions/${a.sid}/request`)).status).toBe(200);
    expect((await call('POST', `/public/sessions/${a.sid}/fields/${a.fieldId}`, SIG)).status).toBe(
      201,
    );
    const results = await Promise.all(
      [0, 1, 2].map(() => call('POST', `/public/sessions/${a.sid}/complete`, CONSENT)),
    );
    for (const r of results) {
      expect(r.status).toBe(201);
      expect(r.json.completed).toBe(true);
    }
    expect(results.filter((r) => r.json.idempotent !== true).length).toBe(1);
    expect(await deliveries(orgId, 'recipient.completed')).toBe(1);
    expect(
      enqueued.filter((e) => e.name === 'invitation' && e.payload.recipientId === b.recipientId)
        .length,
    ).toBe(1);
    const row = await prisma.recipient.findUniqueOrThrow({ where: { id: a.recipientId } });
    expect(row.status).toBe('completed');
  });

  it('parallèle : A et B terminent en même temps -> la demande est finalisée exactement une fois', async () => {
    for (let i = 0; i < 10; i++) {
      const { requestId, signers } = await seed('parallel');
      for (const s of signers) {
        expect((await call('GET', `/public/sessions/${s.sid}/request`)).status).toBe(200);
        expect(
          (await call('POST', `/public/sessions/${s.sid}/fields/${s.fieldId}`, SIG)).status,
        ).toBe(201);
      }
      const results = await Promise.all(
        signers.map((s) => call('POST', `/public/sessions/${s.sid}/complete`, CONSENT)),
      );
      for (const r of results) expect(r.status).toBe(201);
      const req = await prisma.signatureRequest.findUniqueOrThrow({ where: { id: requestId } });
      expect(req.status).toBe('finalizing');
      expect(finalized.filter((id) => id === requestId).length).toBe(1);
    }
  });

  it('complete et decline concurrents : un seul gagne, état final cohérent', async () => {
    for (let i = 0; i < 5; i++) {
      const { orgId, requestId, signers } = await seed('parallel');
      const [a] = signers;
      await call('GET', `/public/sessions/${a.sid}/request`);
      await call('POST', `/public/sessions/${a.sid}/fields/${a.fieldId}`, SIG);
      const [c, d] = await Promise.all([
        call('POST', `/public/sessions/${a.sid}/complete`, CONSENT),
        call('POST', `/public/sessions/${a.sid}/decline`, { reason: 'x' }),
      ]);
      const row = await prisma.recipient.findUniqueOrThrow({ where: { id: a.recipientId } });
      const req = await prisma.signatureRequest.findUniqueOrThrow({ where: { id: requestId } });
      if (row.status === 'completed') {
        expect(c.status).toBe(201);
        expect(d.status).toBe(409);
        expect(d.json.code).toBe('RECIPIENT_ALREADY_DONE');
        expect(await deliveries(orgId, 'request.declined')).toBe(0);
        expect(await deliveries(orgId, 'recipient.completed')).toBe(1);
      } else {
        expect(row.status).toBe('declined');
        expect(d.status).toBe(201);
        expect(c.status).toBe(409);
        expect(c.json.code).toBe('RECIPIENT_ALREADY_DONE');
        expect(await deliveries(orgId, 'recipient.completed')).toBe(0);
        expect(req.status).toBe('declined');
      }
    }
  });

  it('A refusé : la vue reste lisible (declined), champ et complete -> 409', async () => {
    const { signers } = await seed('parallel');
    const [a] = signers;
    expect((await call('POST', `/public/sessions/${a.sid}/decline`, { reason: 'non' })).status).toBe(
      201,
    );
    const view = await call('GET', `/public/sessions/${a.sid}/request`);
    expect(view.status).toBe(200);
    expect(view.json.recipient.status).toBe('declined');
    const row = await prisma.recipient.findUniqueOrThrow({ where: { id: a.recipientId } });
    expect(row.status).toBe('declined');

    const field = await call('POST', `/public/sessions/${a.sid}/fields/${a.fieldId}`, SIG);
    expect(field.status).toBe(409);
    expect(field.json.code).toBe('RECIPIENT_ALREADY_DONE');
    const complete = await call('POST', `/public/sessions/${a.sid}/complete`, CONSENT);
    expect(complete.status).toBe(409);
    expect(complete.json.code).toBe('RECIPIENT_ALREADY_DONE');
    const decline = await call('POST', `/public/sessions/${a.sid}/decline`, { reason: 'x' });
    expect(decline.status).toBe(409);
  });

  it('demande hors état ouvert (annulée) : champ, complete, refus -> 409 REQUEST_NOT_OPEN', async () => {
    const { requestId, signers } = await seed('parallel');
    const [a] = signers;
    await prisma.signatureRequest.update({ where: { id: requestId }, data: { status: 'cancelled' } });
    const field = await call('POST', `/public/sessions/${a.sid}/fields/${a.fieldId}`, SIG);
    expect(field.status).toBe(409);
    expect(field.json.code).toBe('REQUEST_NOT_OPEN');
    const complete = await call('POST', `/public/sessions/${a.sid}/complete`, CONSENT);
    expect(complete.status).toBe(409);
    expect(complete.json.code).toBe('REQUEST_NOT_OPEN');
    const decline = await call('POST', `/public/sessions/${a.sid}/decline`, { reason: 'x' });
    expect(decline.status).toBe(409);
    expect(decline.json.code).toBe('REQUEST_NOT_OPEN');
  });
});
