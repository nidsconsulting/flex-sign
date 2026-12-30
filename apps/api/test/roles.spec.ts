import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { config } from 'dotenv';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { IdentityService } from '../src/identity/identity.service';
import { QueueService } from '../src/queue/queue.service';
import { SessionAuthGuard } from '../src/common/guards/session-auth.guard';
import { ApiKeyAuthGuard } from '../src/common/guards/api-key-auth.guard';
import { CombinedAuthGuard } from '../src/common/guards/combined-auth.guard';
import { TenancyController } from '../src/tenancy/tenancy.controller';
import { TenancyService } from '../src/tenancy/tenancy.service';
import { RequestsController } from '../src/requests/requests.controller';
import { RequestsService } from '../src/requests/requests.service';
import { DocumentsController } from '../src/documents/documents.controller';
import { DocumentsService } from '../src/documents/documents.service';
import { TemplatesController } from '../src/templates/templates.controller';
import { TemplatesService } from '../src/templates/templates.service';
import { WebhooksController } from '../src/webhooks/webhooks.controller';
import { WebhooksService } from '../src/webhooks/webhooks.service';
import { EvidenceController } from '../src/evidence/evidence.controller';
import { EvidenceService } from '../src/evidence/evidence.service';
import { configureApp } from '../src/bootstrap/configure-app';

/**
 * Autorisation par rôle (C3) : vrais contrôleurs et vrais gardes, services
 * métier remplacés par des sondes (sauf TenancyService, dont les règles
 * d'attribution de rôle sont testées pour de vrai sous le rôle runtime).
 */

const RUN = `roles${Date.now()}`;
const prisma = new PrismaService(ownerDb());
const RUNTIME_URL =
  'postgresql://gopaas_sign_app:gopaas_sign_app_dev@localhost:5432/gopaas_sign?schema=public';
const runtime = new PrismaService({ datasources: { db: { url: RUNTIME_URL } } });

const ok = async () => ({ ok: true });
// Toute méthode métier répond { ok: true } ; ni `then` ni crochets de cycle de vie.
const stub = new Proxy(
  {},
  { get: (_t, p) => (typeof p === 'string' && p !== 'then' && !p.startsWith('on') ? ok : undefined) },
);
const queues = { enqueue: async () => 'job' };
const identity = new IdentityService(runtime);

const ID = '00000000-0000-4000-8000-000000000001';
let app: INestApplication;
let base: string;
let orgId: string;
const tokens: Record<string, string> = {};
let apiKey: string;

async function call(
  who: string,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
) {
  const headers: Record<string, string> = {};
  if (who === 'apikey') headers.authorization = `Bearer ${apiKey}`;
  else headers['x-session-token'] = tokens[who];
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : {} };
}

async function member(name: string, role: 'owner' | 'admin' | 'member' | 'viewer') {
  const u = await prisma.user.create({
    data: { email: `${RUN}-${name}@roles.test`, passwordHash: 'x' },
  });
  await prisma.membership.create({ data: { organizationId: orgId, userId: u.id, role } });
  const raw = randomBytes(32).toString('base64url');
  await prisma.session.create({
    data: {
      userId: u.id,
      tokenHash: createHash('sha256').update(raw).digest('hex'),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  tokens[name] = raw;
  return u;
}

beforeAll(async () => {
  await prisma.$connect();
  await runtime.$connect();
  const org = await prisma.organization.create({ data: { name: `Org ${RUN}` } });
  orgId = org.id;
  await member('owner', 'owner');
  await member('admin', 'admin');
  await member('member', 'member');
  await member('viewer', 'viewer');
  apiKey = `gsk_${randomBytes(32).toString('base64url')}`;
  await prisma.apiCredential.create({
    data: {
      organizationId: orgId,
      name: 'roles',
      keyPrefix: apiKey.slice(0, 12),
      keyHash: await argon2.hash(apiKey, { type: argon2.argon2id }),
      scopes: [],
    },
  });

  const mod = await Test.createTestingModule({
    controllers: [
      TenancyController,
      RequestsController,
      DocumentsController,
      TemplatesController,
      WebhooksController,
      EvidenceController,
    ],
    providers: [
      { provide: PrismaService, useValue: runtime },
      { provide: QueueService, useValue: queues },
      { provide: IdentityService, useValue: identity },
      {
        provide: TenancyService,
        useValue: new TenancyService(runtime, identity, queues as unknown as QueueService),
      },
      { provide: RequestsService, useValue: stub },
      { provide: DocumentsService, useValue: stub },
      { provide: TemplatesService, useValue: stub },
      { provide: WebhooksService, useValue: stub },
      { provide: EvidenceService, useValue: stub },
      SessionAuthGuard,
      ApiKeyAuthGuard,
      CombinedAuthGuard,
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

const REQUEST_BODY = {
  document_id: ID,
  recipients: [{ name: 'A', email: 'a@roles.test', order_index: 1 }],
};
const TEMPLATE_BODY = { name: 'T' };

/** Routes d'écriture courante : refusées au viewer, ouvertes aux autres et aux clés API. */
const WRITER_ROUTES: Array<[string, 'POST', string, unknown?]> = [
  ['create request', 'POST', '/signature-requests', REQUEST_BODY],
  ['send', 'POST', `/signature-requests/${ID}/send`, {}],
  ['cancel', 'POST', `/signature-requests/${ID}/cancel`, {}],
  ['remind', 'POST', `/signature-requests/${ID}/remind`, {}],
  ['upload document', 'POST', '/documents'],
  ['create template', 'POST', '/templates', TEMPLATE_BODY],
  ['template version', 'POST', `/templates/${ID}/versions`, {}],
  ['evidence export', 'POST', `/signature-requests/${ID}/evidence/export`, {}],
];

const ADMIN_ROUTES: Array<[string, 'POST' | 'DELETE', string, unknown?]> = [
  ['register webhook', 'POST', '/webhook-endpoints', { url: 'https://hooks.example.com/x' }],
  ['delete webhook', 'DELETE', `/webhook-endpoints/${ID}`],
  ['rotate webhook secret', 'POST', `/webhook-endpoints/${ID}/rotate-secret`, {}],
];

describe('viewer : lecture seule', () => {
  for (const [label, method, path, body] of [...WRITER_ROUTES, ...ADMIN_ROUTES]) {
    it(`${label} -> 403 INSUFFICIENT_ROLE`, async () => {
      const res = await call('viewer', method, path, body);
      expect(res.status).toBe(403);
      expect(res.json.code).toBe('INSUFFICIENT_ROLE');
    });
  }
  it('lectures autorisées (liste des demandes, points d’accès webhook)', async () => {
    expect((await call('viewer', 'GET', '/signature-requests')).status).toBe(200);
    expect((await call('viewer', 'GET', '/webhook-endpoints')).status).toBe(200);
  });
  it('invitation de membre -> 403', async () => {
    const res = await call('viewer', 'POST', '/organizations/invitations', {
      email: `${RUN}-self@roles.test`,
      role: 'owner',
    });
    expect(res.status).toBe(403);
    expect(res.json.code).toBe('INSUFFICIENT_ROLE');
  });
});

describe('member : écrit les demandes, pas l’administration', () => {
  for (const [label, method, path, body] of WRITER_ROUTES) {
    it(`${label} -> autorisé`, async () => {
      const res = await call('member', method, path, body);
      expect(res.status).not.toBe(403);
    });
  }
  for (const [label, method, path, body] of ADMIN_ROUTES) {
    it(`${label} -> 403`, async () => {
      const res = await call('member', method, path, body);
      expect(res.status).toBe(403);
      expect(res.json.code).toBe('INSUFFICIENT_ROLE');
    });
  }
  it('invitation -> 403', async () => {
    const res = await call('member', 'POST', '/organizations/invitations', {
      email: `${RUN}-m2@roles.test`,
    });
    expect(res.status).toBe(403);
  });
});

describe('admin', () => {
  for (const [label, method, path, body] of ADMIN_ROUTES) {
    it(`${label} -> autorisé`, async () => {
      expect((await call('admin', method, path, body)).status).not.toBe(403);
    });
  }
  it('invite un membre -> 201', async () => {
    const res = await call('admin', 'POST', '/organizations/invitations', {
      email: `${RUN}-new1@roles.test`,
      role: 'member',
    });
    expect(res.status).toBe(201);
    expect(res.json.role).toBe('member');
  });
  it('ne peut pas accorder owner -> 403 ROLE_ASSIGNMENT_FORBIDDEN', async () => {
    const res = await call('admin', 'POST', '/organizations/invitations', {
      email: `${RUN}-new2@roles.test`,
      role: 'owner',
    });
    expect(res.status).toBe(403);
    expect(res.json.code).toBe('ROLE_ASSIGNMENT_FORBIDDEN');
  });
  it('ne peut pas modifier le rôle d’un owner -> 403', async () => {
    const res = await call('admin', 'POST', '/organizations/invitations', {
      email: `${RUN}-owner@roles.test`,
      role: 'viewer',
    });
    expect(res.status).toBe(403);
    expect(res.json.code).toBe('ROLE_ASSIGNMENT_FORBIDDEN');
    const m = await prisma.membership.findFirst({
      where: { organizationId: orgId, user: { email: `${RUN}-owner@roles.test` } },
    });
    expect(m?.role).toBe('owner');
  });
});

describe('owner', () => {
  it('peut accorder owner -> 201', async () => {
    const res = await call('owner', 'POST', '/organizations/invitations', {
      email: `${RUN}-co@roles.test`,
      role: 'owner',
    });
    expect(res.status).toBe(201);
    expect(res.json.role).toBe('owner');
  });
  it('ne peut pas retirer le dernier owner actif -> 409 LAST_OWNER', async () => {
    const lone = await prisma.organization.create({ data: { name: `Org ${RUN} lone` } });
    try {
      const owner = await prisma.user.findUniqueOrThrow({
        where: { email: `${RUN}-owner@roles.test` },
      });
      await prisma.membership.create({
        data: { organizationId: lone.id, userId: owner.id, role: 'owner' },
      });
      const res = await fetch(base + '/organizations/invitations', {
        method: 'POST',
        headers: {
          'x-session-token': tokens.owner,
          'x-organization-id': lone.id,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ email: `${RUN}-owner@roles.test`, role: 'viewer' }),
      });
      expect(res.status).toBe(409);
      expect((await res.json()).code).toBe('LAST_OWNER');
    } finally {
      await prisma.organization.delete({ where: { id: lone.id } });
    }
  });
});

describe('clé API (intégration GoPaaS / SDK PHP)', () => {
  for (const [label, method, path, body] of [...WRITER_ROUTES, ...ADMIN_ROUTES]) {
    it(`${label} -> autorisé`, async () => {
      expect((await call('apikey', method, path, body)).status).not.toBe(403);
    });
  }
  it('invitation de membre -> 403 API_KEY_NOT_ALLOWED', async () => {
    const res = await call('apikey', 'POST', '/organizations/invitations', {
      email: `${RUN}-key@roles.test`,
      role: 'owner',
    });
    expect(res.status).toBe(403);
    expect(res.json.code).toBe('API_KEY_NOT_ALLOWED');
    expect(
      await prisma.user.findUnique({ where: { email: `${RUN}-key@roles.test` } }),
    ).toBeNull();
  });
});
