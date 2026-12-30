import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import * as argon2 from 'argon2';
import { PDFDocument } from 'pdf-lib';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Reflector } from '@nestjs/core';
import { config } from 'dotenv';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { checkResolvedAddress, openSecret } from '@gopaas-sign/server-runtime';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { QueueService } from '../src/queue/queue.service';
import { S3StorageService } from '../src/storage/s3-storage.service';
import { EvidenceService } from '../src/evidence/evidence.service';
import { FinalizationService } from '../src/pdf-signing/finalization.service';
import { VisualPdfSigningProvider } from '../src/pdf-signing/visual-pdf-signing.provider';
import { RequestsService } from '../src/requests/requests.service';
import { PublicSigningService } from '../src/public-signing/public-signing.service';
import { RegisterWebhookDto, WebhooksController } from '../src/webhooks/webhooks.controller';
import { WebhooksService } from '../src/webhooks/webhooks.service';
import { WebhookEventsService } from '../src/webhooks/webhook-events.service';
import { SessionAuthGuard } from '../src/common/guards/session-auth.guard';
import { ApiKeyAuthGuard } from '../src/common/guards/api-key-auth.guard';
import { CombinedAuthGuard } from '../src/common/guards/combined-auth.guard';
import { IdentityService } from '../src/identity/identity.service';
import { configureApp } from '../src/bootstrap/configure-app';
// Le vrai processeur du worker : API → base → job → worker → récepteur.
import { deliverWebhook } from '../../worker/src/processors/webhook.processor';

const HOST = 'gopaas-app.internal';
const RUN = `wh${Date.now()}`;
const DATA_KEY = randomBytes(32);
const RUNTIME_URL =
  'postgresql://gopaas_sign_app:gopaas_sign_app_dev@localhost:5432/gopaas_sign?schema=public';
const prisma = new PrismaService(ownerDb()); // propriétaire : amorçage, contrôles, nettoyage
const runtime = new PrismaService({ datasources: { db: { url: RUNTIME_URL } } });

class MemoryStorage {
  readonly objects = new Map<string, Buffer>();
  buildSignedKey(org: string, req: string, sha: string) {
    return `org/${org}/signed/${req}/${sha}.pdf`;
  }
  buildEvidenceKey(org: string, req: string, name: string) {
    return `org/${org}/evidence/${req}/${name}`;
  }
  async putObject(key: string, body: Buffer) {
    this.objects.set(key, body);
  }
  async getObjectBuffer(key: string) {
    const b = this.objects.get(key);
    if (!b) throw new Error(`missing ${key}`);
    return b;
  }
}

type QueuedJob = { queue: string; name: string; data: Record<string, unknown>; jobId?: string };
class CapturingQueue {
  readonly jobs: QueuedJob[] = [];
  async enqueue(queue: string, name: string, data: Record<string, unknown>, jobId?: string) {
    this.jobs.push({ queue, name, data, jobId });
    return jobId ?? `job_${this.jobs.length}`;
  }
}

function lanAddress(): string | undefined {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (checkResolvedAddress(HOST, a.address, [HOST]).ok) return a.address;
    }
  }
  return undefined;
}

const storage = new MemoryStorage();
const queue = new CapturingQueue();
const keys = new Map<string, string>();
const orgIds: string[] = [];
const previousEnv = {
  hosts: process.env.WEBHOOK_ALLOWED_INTERNAL_HOSTS,
  key: process.env.DATA_ENCRYPTION_KEY,
};
let userId: string;
let app: INestApplication;
let base: string;
let requests: RequestsService;
let signing: PublicSigningService;
let ip: string | undefined;
let receiver: Server | undefined;
let receiverUrl: string;
const received: Array<{ req: IncomingMessage; body: string }> = [];

beforeAll(async () => {
  process.env.WEBHOOK_ALLOWED_INTERNAL_HOSTS = HOST;
  process.env.DATA_ENCRYPTION_KEY = DATA_KEY.toString('base64');
  await prisma.$connect();
  await runtime.$connect();
  const who = await runtime.$queryRaw<{ u: string }[]>`SELECT current_user AS u`;
  expect(who[0].u).toBe('gopaas_sign_app');
  const u = await prisma.user.create({ data: { email: `${RUN}@webhook.test`, passwordHash: 'x' } });
  userId = u.id;

  ip = lanAddress();
  receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ req, body });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => receiver!.listen(0, ip ?? '127.0.0.1', r));
  receiverUrl = `http://${HOST}:${(receiver.address() as AddressInfo).port}/hooks/gopaas-sign`;

  const mod = await Test.createTestingModule({
    controllers: [WebhooksController],
    providers: [
      { provide: PrismaService, useValue: runtime },
      { provide: QueueService, useValue: queue },
      { provide: S3StorageService, useValue: storage },
      { provide: IdentityService, useValue: new IdentityService(runtime) },
      Reflector,
      SessionAuthGuard,
      ApiKeyAuthGuard,
      CombinedAuthGuard,
      WebhooksService,
      WebhookEventsService,
      RequestsService,
      PublicSigningService,
      FinalizationService,
      VisualPdfSigningProvider,
      EvidenceService,
    ],
  }).compile();
  app = mod.createNestApplication();
  configureApp(app, {});
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost') + '/api/v1';
  requests = mod.get(RequestsService);
  signing = mod.get(PublicSigningService);
});

afterAll(async () => {
  await app?.close();
  if (receiver) await new Promise<void>((r) => receiver!.close(() => r()));
  for (const id of orgIds) {
    for (const table of ['evidence_package', 'signature_event']) {
      await prisma
        .$executeRawUnsafe(`DELETE FROM ${table} WHERE organization_id = '${id}'::uuid`)
        .catch(() => undefined);
    }
  }
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } }).catch(() => undefined);
  await runtime.$disconnect();
  await prisma.$disconnect();
  for (const [name, value] of [
    ['WEBHOOK_ALLOWED_INTERNAL_HOSTS', previousEnv.hosts],
    ['DATA_ENCRYPTION_KEY', previousEnv.key],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

async function newOrg(name: string) {
  const o = await prisma.organization.create({ data: { name: `Org ${RUN} ${name}` } });
  orgIds.push(o.id);
  const raw = `gsk_${randomBytes(24).toString('base64url')}`;
  await prisma.apiCredential.create({
    data: {
      organizationId: o.id,
      name: 'test',
      keyPrefix: raw.slice(0, 12),
      keyHash: await argon2.hash(raw, { type: argon2.argon2id }),
      scopes: [],
    },
  });
  keys.set(o.id, raw);
  return o.id;
}

function post(path: string, org: string, body: unknown) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${keys.get(org)}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function register(org: string, url: string) {
  const res = await post('/webhook-endpoints', org, { url });
  const json = await res.json();
  return { status: res.status, json };
}

let devisPdf: Buffer | undefined;
async function newRequest(org: string, signers = 1) {
  if (!devisPdf) {
    const d = await PDFDocument.create();
    d.addPage([595, 842]);
    devisPdf = Buffer.from(await d.save());
  }
  const pdf = devisPdf;
  const doc = await prisma.document.create({
    data: {
      organizationId: org,
      objectKey: `org/${org}/documents/${randomUUID()}.pdf`,
      sha256: createHash('sha256').update(pdf).digest('hex'),
      sizeBytes: BigInt(pdf.length),
      originalFilename: 'devis.pdf',
    },
  });
  storage.objects.set(doc.objectKey, pdf);
  const req = await requests.create(org, userId, {
    document_id: doc.id,
    external_reference: `affaire-${RUN}`,
    recipients: Array.from({ length: signers }, (_, i) => ({
      name: `Signataire ${i}`,
      email: `s${i}.${RUN}@webhook.test`,
      order_index: i,
    })),
  });
  return req.id;
}

function webhookJobsFor(org: string) {
  return queue.jobs.filter((j) => j.queue === 'webhook' && j.data.organizationId === org);
}

/** Échange du jeton puis OTP par email (code lu dans le job capturé). */
async function verifiedSession(token: string) {
  const session = await signing.exchangeToken(token);
  await signing.requestOtp(session.session_id);
  const otpJob = [...queue.jobs].reverse().find((j) => j.queue === 'email' && j.name === 'otp');
  const { signing_access } = await signing.verifyOtp(session.session_id, String(otpJob!.data.otp));
  return { ...session, access: signing_access };
}

describe('enregistrement des points d’accès', () => {
  it('le DTO laisse la politique d’URL au service (http interne non refusé d’office)', async () => {
    // Sous vitest (esbuild, sans métadonnées de types), le ValidationPipe ne voit
    // pas le DTO : on le valide directement, comme le ferait l'application.
    const errorsFor = (url: unknown) =>
      validate(plainToInstance(RegisterWebhookDto, { url }), {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
    expect(await errorsFor(`http://${HOST}/hooks/gopaas-sign`)).toHaveLength(0);
    expect(await errorsFor('https://hooks.example.com/a')).toHaveLength(0);
    expect(await errorsFor(42)).not.toHaveLength(0);
    expect(await errorsFor(`https://a.example.com/${'x'.repeat(2100)}`)).not.toHaveLength(0);
  });

  it('http:// accepté pour un hôte interne listé, refusé sinon ; secret rendu une fois et stocké chiffré', async () => {
    const org = await newOrg('reg');
    const ok = await register(org, `http://${HOST}/hooks/gopaas-sign`);
    expect(ok.status).toBe(201);
    expect(ok.json.secret).toMatch(/^whsec_/);

    const refused = await register(org, 'http://other.internal/hook');
    expect(refused.status).toBe(400);
    expect(refused.json.code).toBe('WEBHOOK_HTTPS_REQUIRED');
    const notUrl = await register(org, 'pas une url');
    expect(notUrl.status).toBe(400);

    const ep = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: ok.json.id } });
    expect(ep.secretEncrypted).toBeTruthy();
    expect(ep.secretEncrypted).not.toContain(ok.json.secret);
    expect(openSecret(ep.secretEncrypted!, DATA_KEY)).toBe(ok.json.secret);
    expect(ep.secretHash).toBe(createHash('sha256').update(ok.json.secret).digest('hex'));

    const list = await fetch(`${base}/webhook-endpoints`, {
      headers: { authorization: `Bearer ${keys.get(org)}` },
    }).then((r) => r.text());
    expect(list).not.toContain(ok.json.secret);
    expect(list).not.toContain(ep.secretEncrypted!);

    const rotated = await post(`/webhook-endpoints/${ok.json.id}/rotate-secret`, org, {});
    const { secret } = await rotated.json();
    const after = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: ok.json.id } });
    expect(openSecret(after.secretEncrypted!, DATA_KEY)).toBe(secret);
  });
});

describe('émission des événements', () => {
  it('finaliser une demande → une livraison request.completed par point d’accès actif, jobs { organizationId, deliveryId }, puis livraison signée par le worker', async () => {
    const org = await newOrg('flow');
    const a = await register(org, receiverUrl);
    const b = await register(org, 'https://hooks.example.com/gopaas-sign');
    expect([a.status, b.status]).toEqual([201, 201]);
    const disabled = await prisma.webhookEndpoint.create({
      data: {
        organizationId: org,
        url: 'https://disabled.example.com/hook',
        secretHash: 'x',
        secretHint: 'whsec_x',
        enabled: false,
      },
    });

    const requestId = await newRequest(org);
    const sent = await requests.send(org, requestId);
    const session = await verifiedSession(sent.invitation_tokens[0].token);
    await signing.complete(session.session_id, { text: 'J’accepte', version: 'v1' }, session.access);

    const status = await prisma.signatureRequest.findUniqueOrThrow({ where: { id: requestId } });
    expect(status.status).toBe('completed');

    const deliveries = await prisma.webhookDelivery.findMany({ where: { organizationId: org } });
    const byType = (t: string) => deliveries.filter((d) => d.eventType === t);
    for (const type of ['request.sent', 'recipient.completed', 'request.completed']) {
      const rows = byType(type);
      expect(rows.map((r) => r.endpointId).sort(), type).toEqual([a.json.id, b.json.id].sort());
      expect(new Set(rows.map((r) => r.eventId)).size, type).toBe(1);
      for (const r of rows) {
        expect(r.status).toBe('pending');
        expect(r.payload).toMatchObject({
          id: r.eventId,
          type,
          organization_id: org,
          data: { request_id: requestId, external_reference: `affaire-${RUN}` },
        });
      }
    }
    expect(deliveries).toHaveLength(6);
    expect(deliveries.some((d) => d.endpointId === disabled.id)).toBe(false);
    expect(byType('request.completed')[0].payload).toMatchObject({ data: { status: 'completed' } });
    expect(byType('recipient.completed')[0].payload).toMatchObject({
      data: { recipient_id: session.recipient_id },
    });

    const jobs = webhookJobsFor(org);
    expect(jobs).toHaveLength(6);
    for (const j of jobs) {
      expect(Object.keys(j.data).sort()).toEqual(['deliveryId', 'organizationId']);
      expect(j.jobId).toBe(`delivery_${j.data.deliveryId}`);
    }
    expect(jobs.map((j) => j.data.deliveryId).sort()).toEqual(deliveries.map((d) => d.id).sort());
    const serialized = JSON.stringify(jobs);
    expect(serialized).not.toContain(a.json.secret);
    expect(serialized).not.toContain('http');
    // Plus aucun job hérité sans livraison.
    expect(queue.jobs.filter((j) => j.queue === 'webhook' && !j.data.deliveryId)).toHaveLength(0);

    // Worker : livraison de request.completed au récepteur interne.
    if (!ip) return; // pas d'interface privée : la livraison est couverte par les tests du worker
    const target = byType('request.completed').find((d) => d.endpointId === a.json.id)!;
    const job = jobs.find((j) => j.data.deliveryId === target.id)!;
    const result = await deliverWebhook(
      job.data as { organizationId: string; deliveryId: string },
      { final: false },
      {
        withOrganization: (o, fn) => runtime.withOrganization(o, fn),
        dataKey: () => DATA_KEY,
        allowedInternalHosts: [HOST],
        resolver: (_h, _o, cb) => cb(null, [{ address: ip!, family: 4 }]),
        timeoutMs: 5000,
        log: () => undefined,
      },
    );
    expect(result).toMatchObject({ delivered: true, status: 204 });
    expect(received).toHaveLength(1);
    const { req, body } = received[0];
    const ts = String(req.headers['x-gopaas-sign-timestamp']);
    const expected = `sha256=${createHmac('sha256', a.json.secret).update(`${ts}.${body}`).digest('hex')}`;
    expect(req.headers['x-gopaas-sign-signature']).toBe(expected);
    expect(req.headers['x-gopaas-sign-event-id']).toBe(target.eventId);
    expect(JSON.parse(body)).toMatchObject({
      id: target.eventId,
      type: 'request.completed',
      data: { request_id: requestId, status: 'completed' },
    });
    const after = await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: target.id } });
    expect(after).toMatchObject({ status: 'delivered', attempts: 1, responseStatus: 204 });
  });

  it('séquentiel : recipient.completed par signataire, request.completed une seule fois à la dernière signature', async () => {
    const org = await newOrg('seq');
    const a = await register(org, 'https://hooks.example.com/a');
    expect(a.status).toBe(201);
    const requestId = await newRequest(org, 2);
    const sent = await requests.send(org, requestId);
    // Premier signataire : jeton de l'envoi ; suivant : jeton renouvelé, reçu
    // dans l'email d'invitation émis à son tour (le jeton d'envoi est remplacé).
    const first = await verifiedSession(sent.invitation_tokens[0]!.token);
    await signing.complete(first.session_id, { text: 'ok', version: 'v1' }, first.access);
    const mid = await prisma.webhookDelivery.findMany({ where: { organizationId: org } });
    expect(mid.map((d) => d.eventType).sort()).toEqual(['recipient.completed', 'request.sent']);
    const nextJob = [...queue.jobs]
      .reverse()
      .find((j) => j.queue === 'email' && j.name === 'invitation' && j.data.requestId === requestId);
    const nextToken = String(nextJob!.data.link).split('/sign/')[1]!;
    const second = await verifiedSession(nextToken);
    await signing.complete(second.session_id, { text: 'ok', version: 'v1' }, second.access);
    const types = (await prisma.webhookDelivery.findMany({ where: { organizationId: org } }))
      .map((d) => d.eventType)
      .sort();
    expect(types).toEqual([
      'recipient.completed',
      'recipient.completed',
      'request.completed',
      'request.sent',
    ]);
  });

  it('annulation et refus : request.cancelled, request.declined', async () => {
    const org = await newOrg('end');
    await register(org, 'https://hooks.example.com/a');

    const cancelled = await newRequest(org);
    await requests.send(org, cancelled);
    await requests.cancel(org, cancelled);

    const declined = await newRequest(org);
    const sent = await requests.send(org, declined);
    const s = await verifiedSession(sent.invitation_tokens[0].token);
    await signing.decline(s.session_id, 'prix', s.access);

    const rows = await prisma.webhookDelivery.findMany({ where: { organizationId: org } });
    const of = (id: string) =>
      rows
        .filter((r) => (r.payload as { data: { request_id: string } }).data.request_id === id)
        .map((r) => r.eventType)
        .sort();
    expect(of(cancelled)).toEqual(['request.cancelled', 'request.sent']);
    expect(of(declined)).toEqual(['request.declined', 'request.sent']);
    expect(webhookJobsFor(org)).toHaveLength(4);
  });

  it('transaction annulée après émission : aucune livraison ni job', async () => {
    const org = await newOrg('rollback');
    await register(org, 'https://hooks.example.com/a');
    const requestId = await newRequest(org);
    const events = app.get(WebhookEventsService);
    await expect(
      events.transaction(org, async (_tx, emit) => {
        await emit('request.sent', { request_id: requestId });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(webhookJobsFor(org)).toHaveLength(0);
    expect(await prisma.webhookDelivery.count({ where: { organizationId: org } })).toBe(0);

    // Même chemin, validé : une livraison et un job, mis en file après la validation.
    await events.transaction(org, (_tx, emit) => emit('request.sent', { request_id: requestId }));
    expect(webhookJobsFor(org)).toHaveLength(1);
    expect(await prisma.webhookDelivery.count({ where: { organizationId: org } })).toBe(1);
  });

  it('organisation sans point d’accès : aucun job', async () => {
    const org = await newOrg('none');
    const requestId = await newRequest(org);
    await requests.send(org, requestId);
    expect(webhookJobsFor(org)).toHaveLength(0);
  });
});
