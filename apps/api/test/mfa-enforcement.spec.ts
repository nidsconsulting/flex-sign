import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { config } from 'dotenv';
import {
  Controller,
  Get,
  INestApplication,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import * as argon2 from 'argon2';
import { authenticator } from 'otplib';
import { openSecret } from '@gopaas-sign/server-runtime';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { IdentityService } from '../src/identity/identity.service';
import { IdentityController } from '../src/identity/identity.controller';
import { SessionAuthGuard } from '../src/common/guards/session-auth.guard';
import { ApiKeyAuthGuard } from '../src/common/guards/api-key-auth.guard';
import { CombinedAuthGuard } from '../src/common/guards/combined-auth.guard';
import {
  OrgContext,
  OrgContextPayload,
} from '../src/common/decorators/org-context.decorator';
import { GlobalExceptionFilter } from '../src/common/filters/global-exception.filter';
import { IdempotencyInterceptor } from '../src/common/interceptors/idempotency.interceptor';
import { Reflector } from '@nestjs/core';

/**
 * Sonde reproduisant la configuration de DocumentsController
 * (`@Controller('documents')` + `CombinedAuthGuard`) sans dépendre du stockage.
 */
@Controller('documents')
@UseGuards(CombinedAuthGuard)
class DocumentsProbeController {
  @Get()
  list(@OrgContext() org: OrgContextPayload) {
    return { organization_id: org.organizationId };
  }
}

const RUN = `mfa${Date.now()}`;
const PASSWORD = 'correct-horse-battery';
const emailOf = (n: string) => `${RUN}-${n}@mfa.test`;

const prisma = new PrismaService(ownerDb());
const identity = new IdentityService(prisma);
let passwordHash: string;
const orgIds: string[] = [];

let app: INestApplication;
let base: string;
// Secrets TOTP chiffrés au repos : clé de test (restaurée avec process.env).
const DATA_KEY = randomBytes(32);
process.env.DATA_ENCRYPTION_KEY = DATA_KEY.toString('base64');
const saved = { ...process.env };

async function boot(opts: { idempotency?: boolean } = {}) {
  const mod = await Test.createTestingModule({
    controllers: [IdentityController, DocumentsProbeController],
    providers: [
      { provide: PrismaService, useValue: prisma },
      { provide: IdentityService, useValue: identity },
      SessionAuthGuard,
      ApiKeyAuthGuard,
      CombinedAuthGuard,
    ],
  }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.use(cookieParser());
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
  );
  app.useGlobalFilters(new GlobalExceptionFilter());
  if (opts.idempotency) {
    app.useGlobalInterceptors(new IdempotencyInterceptor(prisma, app.get(Reflector)));
  }
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost') + '/api/v1';
}

async function call(
  method: 'GET' | 'POST',
  path: string,
  opts: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = opts.cookie;
  const res = await fetch(base + path, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  const setCookie = res.headers.getSetCookie?.() ?? [];
  return {
    status: res.status,
    json: text ? JSON.parse(text) : {},
    cookie: setCookie.find((c) => c.startsWith('session='))?.split(';')[0],
  };
}

async function createUser(
  name: string,
  role: 'owner' | 'admin' | 'member' | null,
  mfaSecret?: string,
) {
  const user = await prisma.user.create({
    data: {
      email: emailOf(name),
      passwordHash,
      mfaSecretEncrypted: mfaSecret ?? null,
      mfaEnabled: Boolean(mfaSecret),
    },
  });
  const org = await prisma.organization.create({
    data: {
      name: `Org ${RUN} ${name}`,
      memberships: role ? { create: { userId: user.id, role } } : undefined,
    },
  });
  orgIds.push(org.id);
  return { user, org };
}

async function login(name: string) {
  const r = await call('POST', '/auth/login', {
    body: { email: emailOf(name), password: PASSWORD },
  });
  expect(r.status).toBe(201);
  expect(r.cookie).toBeTruthy();
  return { cookie: r.cookie!, json: r.json };
}

/** Code TOTP bien formé, différent du code courant (acceptation fortuite ≈ 1e-6). */
function wrongCode(secret: string): string {
  const good = authenticator.generate(secret);
  return String((Number(good) + 500_000) % 1_000_000).padStart(6, '0');
}

beforeAll(async () => {
  await prisma.$connect();
  passwordHash = await argon2.hash(PASSWORD, { type: argon2.argon2id });
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.$disconnect();
});

afterEach(async () => {
  await app?.close();
  app = undefined as unknown as INestApplication;
  process.env = { ...saved };
});

describe('endpoints MFA authentifiés', () => {
  it('mfa/setup et mfa/verify sans session -> 401', async () => {
    await boot();
    const setup = await call('POST', '/auth/mfa/setup', { body: {} });
    expect(setup.status).toBe(401);
    const verify = await call('POST', '/auth/mfa/verify', { body: { token: '123456' } });
    expect(verify.status).toBe(401);
  });

  it('mfa/setup avec session de A et user_id de B -> seul A est modifié', async () => {
    const a = await createUser('setup-a', 'member');
    const b = await createUser('setup-b', 'member');
    await boot();
    const { cookie } = await login('setup-a');

    const r = await call('POST', '/auth/mfa/setup', {
      cookie,
      body: { user_id: b.user.id },
    });
    expect(r.status).toBe(201);
    expect(r.json.otpauth).toMatch(/^otpauth:\/\/totp\//);

    const ua = await prisma.user.findUniqueOrThrow({ where: { id: a.user.id } });
    const ub = await prisma.user.findUniqueOrThrow({ where: { id: b.user.id } });
    expect(ua.mfaSecretEncrypted).toBeTruthy();
    expect(ub.mfaSecretEncrypted).toBeNull();
  });

  it('les réponses MFA ne sont pas mises en cache d’idempotence (secret TOTP)', async () => {
    const { org } = await createUser('idem', 'member');
    await boot({ idempotency: true });
    const { cookie } = await login('idem');
    const key = `${RUN}-idem-key`;
    const headers = { 'idempotency-key': key };

    const first = await call('POST', '/auth/mfa/setup', { cookie, body: {}, headers });
    expect(first.status).toBe(201);
    await new Promise((r) => setTimeout(r, 200));
    const stored = await prisma.idempotencyRecord.findUnique({
      where: { organizationId_key: { organizationId: org.id, key } },
    });
    expect(stored).toBeNull();

    const second = await call('POST', '/auth/mfa/setup', { cookie, body: {}, headers });
    expect(second.json.otpauth).not.toBe(first.json.otpauth);
  });

  it('mfa/setup -> 409 MFA_ALREADY_ENABLED si la MFA est déjà active', async () => {
    const secret = authenticator.generateSecret();
    await createUser('setup-again', 'member', secret);
    await boot();
    const { cookie } = await login('setup-again');
    await call('POST', '/auth/mfa/challenge', {
      cookie,
      body: { token: authenticator.generate(secret) },
    });
    const r = await call('POST', '/auth/mfa/setup', { cookie, body: {} });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('MFA_ALREADY_ENABLED');
    const u = await prisma.user.findUniqueOrThrow({ where: { email: emailOf('setup-again') } });
    // Secret inchangé (rechiffré au challenge depuis la valeur héritée en clair).
    expect(openSecret(u.mfaSecretEncrypted!, DATA_KEY)).toBe(secret);
  });
});

describe('connexion d’un utilisateur MFA', () => {
  it('login -> mfa_required, documents 403 MFA_REQUIRED, challenge -> 200', async () => {
    const secret = authenticator.generateSecret();
    await createUser('mfa-user', 'member', secret);
    await boot();

    const { cookie, json } = await login('mfa-user');
    expect(json.mfa_required).toBe(true);

    const blocked = await call('GET', '/documents', { cookie });
    expect(blocked.status).toBe(403);
    expect(blocked.json.code).toBe('MFA_REQUIRED');

    const me = await call('GET', '/auth/me', { cookie });
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ mfa_enabled: true, mfa_verified: false });

    const bad = await call('POST', '/auth/mfa/challenge', {
      cookie,
      body: { token: wrongCode(secret) },
    });
    expect(bad.status).toBe(401);
    expect(bad.json.code).toBe('MFA_INVALID');
    expect((await call('GET', '/documents', { cookie })).status).toBe(403);

    const ok = await call('POST', '/auth/mfa/challenge', {
      cookie,
      body: { token: authenticator.generate(secret) },
    });
    expect(ok.status).toBe(200);

    const docs = await call('GET', '/documents', { cookie });
    expect(docs.status).toBe(200);
    const me2 = await call('GET', '/auth/me', { cookie });
    expect(me2.json).toMatchObject({ mfa_enabled: true, mfa_verified: true });
  });

  it('login sans MFA -> mfa_required false', async () => {
    await createUser('no-mfa', 'member');
    await boot();
    const { json } = await login('no-mfa');
    expect(json.mfa_required).toBe(false);
  });

  it('mfa/challenge sans session -> 401', async () => {
    await boot();
    const r = await call('POST', '/auth/mfa/challenge', { body: { token: '123456' } });
    expect(r.status).toBe(401);
  });
});

describe('enrôlement obligatoire owner/admin en production', () => {
  it('owner sans MFA -> 403 MFA_ENROLLMENT_REQUIRED, puis setup+verify -> 200', async () => {
    await createUser('prod-owner', 'owner');
    process.env.NODE_ENV = 'production';
    await boot();
    const { cookie, json } = await login('prod-owner');
    expect(json.mfa_required).toBe(false);

    const blocked = await call('GET', '/documents', { cookie });
    expect(blocked.status).toBe(403);
    expect(blocked.json.code).toBe('MFA_ENROLLMENT_REQUIRED');

    const me = await call('GET', '/auth/me', { cookie });
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ mfa_enabled: false, mfa_enrollment_required: true });

    const challenge = await call('POST', '/auth/mfa/challenge', {
      cookie,
      body: { token: '123456' },
    });
    expect(challenge.status).toBe(403);
    expect(challenge.json.code).toBe('MFA_ENROLLMENT_REQUIRED');

    const setup = await call('POST', '/auth/mfa/setup', { cookie, body: {} });
    expect(setup.status).toBe(201);
    const secret = new URL(setup.json.otpauth).searchParams.get('secret')!;
    expect(secret).toBeTruthy();

    const bad = await call('POST', '/auth/mfa/verify', {
      cookie,
      body: { token: wrongCode(secret) },
    });
    expect(bad.status).toBe(401);
    expect(bad.json.code).toBe('MFA_INVALID');

    const ok = await call('POST', '/auth/mfa/verify', {
      cookie,
      body: { token: authenticator.generate(secret) },
    });
    expect(ok.status).toBe(200);

    expect((await call('GET', '/documents', { cookie })).status).toBe(200);
    const me2 = await call('GET', '/auth/me', { cookie });
    expect(me2.json).toMatchObject({
      mfa_enabled: true,
      mfa_verified: true,
      mfa_enrollment_required: false,
    });
  });

  it('après activation de la MFA, une autre session ouverte avant doit passer le challenge', async () => {
    await createUser('prod-other-session', 'owner');
    process.env.NODE_ENV = 'production';
    await boot();
    const first = await login('prod-other-session');
    const second = await login('prod-other-session');

    const setup = await call('POST', '/auth/mfa/setup', { cookie: first.cookie, body: {} });
    const secret = new URL(setup.json.otpauth).searchParams.get('secret')!;
    await call('POST', '/auth/mfa/verify', {
      cookie: first.cookie,
      body: { token: authenticator.generate(secret) },
    });

    const r = await call('GET', '/documents', { cookie: second.cookie });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('MFA_REQUIRED');
  });

  it('admin sans MFA -> 403 MFA_ENROLLMENT_REQUIRED', async () => {
    await createUser('prod-admin', 'admin');
    process.env.NODE_ENV = 'production';
    await boot();
    const { cookie } = await login('prod-admin');
    const r = await call('GET', '/documents', { cookie });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('MFA_ENROLLMENT_REQUIRED');
  });

  it('member sans MFA en production -> 200', async () => {
    await createUser('prod-member', 'member');
    process.env.NODE_ENV = 'production';
    await boot();
    const { cookie } = await login('prod-member');
    expect((await call('GET', '/documents', { cookie })).status).toBe(200);
  });

  it('owner sans MFA hors production -> 200', async () => {
    await createUser('dev-owner', 'owner');
    process.env.NODE_ENV = 'development';
    await boot();
    const { cookie } = await login('dev-owner');
    expect((await call('GET', '/documents', { cookie })).status).toBe(200);
  });

  it('clé API d’une organisation dont l’owner n’a pas la MFA -> 200', async () => {
    const { org } = await createUser('prod-apikey', 'owner');
    const raw = `gsk_${randomBytes(24).toString('base64url')}`;
    await prisma.apiCredential.create({
      data: {
        organizationId: org.id,
        name: 'test',
        keyPrefix: raw.slice(0, 12),
        keyHash: await argon2.hash(raw, { type: argon2.argon2id }),
        scopes: [],
      },
    });
    process.env.NODE_ENV = 'production';
    await boot();
    const r = await call('GET', '/documents', {
      headers: { authorization: `Bearer ${raw}` },
    });
    expect(r.status).toBe(200);
    expect(r.json.organization_id).toBe(org.id);
  });
});
