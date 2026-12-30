import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { config } from 'dotenv';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Prisma } from '@prisma/client';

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
 * Portail signataire : quand la session exige l'OTP (`otp_required` renvoyé au
 * portail), aucune action de signature n'est acceptée avant `otp/verify`.
 * API sous le rôle runtime `gopaas_sign_app` (FORCE RLS), comme en production.
 */

const RUN = `otpreq${Date.now()}`;
const prisma = new PrismaService(ownerDb());
const RUNTIME_URL =
  'postgresql://gopaas_sign_app:gopaas_sign_app_dev@localhost:5432/gopaas_sign?schema=public';
const runtime = new PrismaService({ datasources: { db: { url: RUNTIME_URL } } });

const otps: string[] = [];
const queues = {
  enqueue: async (_q: string, name: string, payload: { otp?: string }) => {
    if (name === 'otp' && payload.otp) otps.push(payload.otp);
  },
};
const finalization = { finalize: async () => undefined };

const orgIds: string[] = [];
let userId: string;
let app: INestApplication;
let base: string;

async function call(method: 'GET' | 'POST', path: string, body?: unknown, access?: string) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (access !== undefined) headers['x-signing-access'] = access;
  const res = await fetch(base + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : {} };
}

/** Demande envoyée à un signataire, avec un champ obligatoire ; renvoie le jeton brut. */
async function seedSigner(settings?: Prisma.InputJsonValue) {
  const org = await prisma.organization.create({
    data: { name: `Org ${RUN} ${orgIds.length}`, ...(settings ? { settings } : {}) },
  });
  orgIds.push(org.id);
  const req = await prisma.signatureRequest.create({
    data: { organizationId: org.id, createdBy: userId, status: 'sent', ordering: 'parallel' },
  });
  const recipient = await prisma.recipient.create({
    data: {
      organizationId: org.id,
      signatureRequestId: req.id,
      name: 'Signataire',
      email: `${RUN}-${orgIds.length}@otp.test`,
      orderIndex: 0,
    },
  });
  const field = await prisma.requestField.create({
    data: {
      organizationId: org.id,
      signatureRequestId: req.id,
      recipientId: recipient.id,
      page: 1,
      x: 10,
      y: 10,
      width: 100,
      height: 40,
      type: 'signature',
      roleKey: 'signer',
    },
  });
  const token = randomBytes(24).toString('base64url');
  await prisma.recipientSession.create({
    data: {
      organizationId: org.id,
      recipientId: recipient.id,
      tokenHash: createHash('sha256').update(token).digest('hex'),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  return { token, fieldId: field.id, requestId: req.id };
}

const CONSENT = { consent_text: 'Je consens.', consent_version: '2026-01' };

beforeAll(async () => {
  await prisma.$connect();
  await runtime.$connect();
  const who = await runtime.$queryRaw<{ u: string }[]>`SELECT current_user AS u`;
  expect(who[0].u).toBe('gopaas_sign_app');
  const u = await prisma.user.create({ data: { email: `${RUN}@otp.test`, passwordHash: 'x' } });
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

describe('OTP exigé à la signature', () => {
  it('otp_required : view, champ, complete et refus -> 403 OTP_REQUIRED ; après otp/verify -> acceptés', async () => {
    const { token, fieldId } = await seedSigner();
    const session = await call('POST', '/public/sessions', { token });
    expect(session.status).toBe(201);
    expect(session.json.otp_required).toBe(true);
    const sid = session.json.session_id as string;

    const view = await call('GET', `/public/sessions/${sid}/request`);
    expect(view.status).toBe(403);
    expect(view.json.code).toBe('OTP_REQUIRED');
    const field = await call('POST', `/public/sessions/${sid}/fields/${fieldId}`, {
      value: 'data:image/png;base64,AAAA',
    });
    expect(field.status).toBe(403);
    expect(field.json.code).toBe('OTP_REQUIRED');
    const complete = await call('POST', `/public/sessions/${sid}/complete`, CONSENT);
    expect(complete.status).toBe(403);
    expect(complete.json.code).toBe('OTP_REQUIRED');
    const decline = await call('POST', `/public/sessions/${sid}/decline`, { reason: 'x' });
    expect(decline.status).toBe(403);
    expect(decline.json.code).toBe('OTP_REQUIRED');

    // Rien n'a été écrit.
    const untouched = await prisma.requestField.findUniqueOrThrow({ where: { id: fieldId } });
    expect(untouched.valueRef).toBeNull();

    expect((await call('POST', `/public/sessions/${sid}/otp/request`, {})).status).toBe(201);
    const code = otps[otps.length - 1];
    const verified = await call('POST', `/public/sessions/${sid}/otp/verify`, { otp: code });
    expect(verified.status).toBe(201);
    expect(verified.json.verified).toBe(true);
    const access = verified.json.signing_access as string;
    expect(access).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 octets base64url

    // Seul le hash du secret est stocké.
    const row = await prisma.recipientSession.findUniqueOrThrow({ where: { id: sid } });
    expect(row.otpAccessHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.otpAccessHash).not.toContain(access);

    expect((await call('GET', `/public/sessions/${sid}/request`, undefined, access)).status).toBe(
      200,
    );
    const filled = await call(
      'POST',
      `/public/sessions/${sid}/fields/${fieldId}`,
      { value: 'data:image/png;base64,AAAA' },
      access,
    );
    expect(filled.status).toBe(201);
    const done = await call('POST', `/public/sessions/${sid}/complete`, CONSENT, access);
    expect(done.status).toBe(201);
    expect(done.json.completed).toBe(true);
  });

  it('vérification liée à qui a vérifié : un autre porteur du lien ne profite pas du code', async () => {
    const { token } = await seedSigner();
    // A ouvre le lien tôt (journaux, email transféré), puis B (le signataire).
    const a = await call('POST', '/public/sessions', { token });
    const b = await call('POST', '/public/sessions', { token });
    const sid = b.json.session_id as string;
    expect(a.json.session_id).toBe(sid); // même ligne de session : d'où le secret d'accès

    await call('POST', `/public/sessions/${sid}/otp/request`, {});
    const ok = await call('POST', `/public/sessions/${sid}/otp/verify`, {
      otp: otps[otps.length - 1],
    });
    expect(ok.status).toBe(201);
    const access = ok.json.signing_access as string;

    // A, sans le secret, ou avec un secret faux : toujours bloqué.
    for (const forged of [undefined, '', 'x'.repeat(43), access.slice(0, -1) + (access.endsWith('A') ? 'B' : 'A')]) {
      const view = await call('GET', `/public/sessions/${sid}/request`, undefined, forged);
      expect(view.status).toBe(403);
      expect(view.json.code).toBe('OTP_REQUIRED');
      const complete = await call('POST', `/public/sessions/${sid}/complete`, CONSENT, forged);
      expect(complete.status).toBe(403);
      expect(complete.json.code).toBe('OTP_REQUIRED');
      const decline = await call('POST', `/public/sessions/${sid}/decline`, { reason: 'x' }, forged);
      expect(decline.status).toBe(403);
    }

    // B, avec son secret : accepté.
    expect((await call('GET', `/public/sessions/${sid}/request`, undefined, access)).status).toBe(
      200,
    );
  });

  it('nouvel échange ou nouvelle vérification : l’ancien secret ne vaut plus', async () => {
    const { token } = await seedSigner();
    const first = await call('POST', '/public/sessions', { token });
    const sid = first.json.session_id as string;
    await call('POST', `/public/sessions/${sid}/otp/request`, {});
    const ok = await call('POST', `/public/sessions/${sid}/otp/verify`, {
      otp: otps[otps.length - 1],
    });
    const oldAccess = ok.json.signing_access as string;

    // Nouvel échange : otp_required à nouveau, l'ancien secret refusé.
    const again = await call('POST', '/public/sessions', { token });
    expect(again.status).toBe(201);
    expect(again.json.otp_required).toBe(true);
    const blocked = await call('POST', `/public/sessions/${sid}/complete`, CONSENT, oldAccess);
    expect(blocked.status).toBe(403);
    expect(blocked.json.code).toBe('OTP_REQUIRED');

    // Nouvelle vérification : nouveau secret accepté, le précédent toujours refusé.
    await call('POST', `/public/sessions/${sid}/otp/request`, {});
    const ok2 = await call('POST', `/public/sessions/${sid}/otp/verify`, {
      otp: otps[otps.length - 1],
    });
    const newAccess = ok2.json.signing_access as string;
    expect(newAccess).not.toBe(oldAccess);
    expect((await call('GET', `/public/sessions/${sid}/request`, undefined, oldAccess)).status).toBe(
      403,
    );
    expect((await call('GET', `/public/sessions/${sid}/request`, undefined, newAccess)).status).toBe(
      200,
    );
  });

  it('organisation sans exigence OTP (settings.otp_required = false) : parcours inchangé', async () => {
    const { token, fieldId } = await seedSigner({ otp_required: false });
    const session = await call('POST', '/public/sessions', { token });
    expect(session.status).toBe(201);
    expect(session.json.otp_required).toBe(false);
    const sid = session.json.session_id as string;

    expect((await call('GET', `/public/sessions/${sid}/request`)).status).toBe(200);
    const filled = await call('POST', `/public/sessions/${sid}/fields/${fieldId}`, {
      value: 'data:image/png;base64,AAAA',
    });
    expect(filled.status).toBe(201);
    const done = await call('POST', `/public/sessions/${sid}/complete`, CONSENT);
    expect(done.status).toBe(201);
    expect(done.json.completed).toBe(true);
  });
});
