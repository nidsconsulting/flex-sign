import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { config } from 'dotenv';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { IdentityService } from '../src/identity/identity.service';
import { IdentityController } from '../src/identity/identity.controller';
import { TenancyService } from '../src/tenancy/tenancy.service';
import { QueueService } from '../src/queue/queue.service';
import { GlobalExceptionFilter } from '../src/common/filters/global-exception.filter';

const RUN = `act${Date.now()}`;
const emailOf = (n: string) => `${RUN}-${n}@activation.test`;
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const STRONG = 'correct-horse-battery';

const prisma = new PrismaService(ownerDb());
const enqueue = vi.fn(async () => 'job1');
const queue = { enqueue } as unknown as QueueService;
const identity = new IdentityService(prisma, queue);
const tenancy = new TenancyService(prisma, identity, queue);

let organizationId: string;
let app: INestApplication;
let base: string;
const saved = { ...process.env };

function tokenOf(link: string): string {
  return new URL(link).searchParams.get('token')!;
}
function lastJob(name: string) {
  const calls = enqueue.mock.calls as unknown as [string, string, Record<string, any>][];
  const hit = [...calls].reverse().find((c) => c[1] === name);
  return hit?.[2];
}

async function post(path: string, body: unknown) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

async function boot() {
  const mod = await Test.createTestingModule({
    controllers: [IdentityController],
    providers: [
      { provide: IdentityService, useValue: identity },
      // Requis par SessionAuthGuard (routes MFA / me du contrôleur).
      { provide: PrismaService, useValue: prisma },
    ],
  }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.use(cookieParser());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost') + '/api/v1';
}

beforeAll(async () => {
  await prisma.$connect();
  const org = await prisma.organization.create({
    data: { name: `Org ${RUN}`, defaultLocale: 'de' },
  });
  organizationId = org.id;
});

afterAll(async () => {
  await prisma.membership.deleteMany({ where: { organizationId } });
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.organization.deleteMany({ where: { id: organizationId } });
  await prisma.$disconnect();
});

beforeEach(() => {
  enqueue.mockClear();
  process.env.PUBLIC_BASE_URL = 'https://sign.test';
});
afterEach(async () => {
  await app?.close();
  app = undefined as unknown as INestApplication;
  process.env = { ...saved };
});

describe('invitation et activation', () => {
  it('invite un nouvel email : jeton créé (haché) + job member_invitation avec lien', async () => {
    const email = emailOf('new');
    await tenancy.inviteMember(organizationId, email, 'member', 'owner');

    const job = lastJob('member_invitation')!;
    expect(job).toMatchObject({
      email,
      locale: 'de',
      organizationName: `Org ${RUN}`,
    });
    expect(job.link).toMatch(/^https:\/\/sign\.test\/activate\?token=[\w-]{43}$/);

    const raw = tokenOf(job.link);
    const row = await prisma.userToken.findUnique({ where: { tokenHash: sha256(raw) } });
    expect(row).toMatchObject({ purpose: 'activation', usedAt: null });
    expect(row!.tokenHash).not.toBe(raw);
    const days = (row!.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
  });

  it('activate -> connexion possible, réutilisation -> INVALID_TOKEN', async () => {
    const email = emailOf('flow');
    await tenancy.inviteMember(organizationId, email, 'member', 'owner');
    const raw = tokenOf(lastJob('member_invitation')!.link);

    await expect(identity.login(email, STRONG)).rejects.toThrow();
    await expect(identity.activateAccount(raw, STRONG)).resolves.toEqual({ accepted: true });
    await expect(identity.login(email, STRONG)).resolves.toMatchObject({ sessionToken: expect.any(String) });

    await expect(identity.activateAccount(raw, STRONG + 'x')).rejects.toMatchObject({
      response: { code: 'INVALID_TOKEN' },
    });
  });

  it('mot de passe trop court -> PASSWORD_TOO_SHORT, jeton conservé', async () => {
    const email = emailOf('short');
    await tenancy.inviteMember(organizationId, email, 'member', 'owner');
    const raw = tokenOf(lastJob('member_invitation')!.link);
    await expect(identity.activateAccount(raw, 'court')).rejects.toMatchObject({
      response: { code: 'PASSWORD_TOO_SHORT' },
    });
    await expect(identity.activateAccount(raw, STRONG)).resolves.toEqual({ accepted: true });
  });

  it('jeton expiré ou inconnu -> INVALID_TOKEN', async () => {
    const email = emailOf('expired');
    await tenancy.inviteMember(organizationId, email, 'member', 'owner');
    const raw = tokenOf(lastJob('member_invitation')!.link);
    await prisma.userToken.update({
      where: { tokenHash: sha256(raw) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await expect(identity.activateAccount(raw, STRONG)).rejects.toMatchObject({
      response: { code: 'INVALID_TOKEN' },
    });
    await expect(identity.activateAccount('inconnu', STRONG)).rejects.toMatchObject({
      response: { code: 'INVALID_TOKEN' },
    });
  });

  it('une nouvelle invitation invalide le jeton précédent non utilisé', async () => {
    const email = emailOf('twice');
    await tenancy.inviteMember(organizationId, email, 'member', 'owner');
    const first = tokenOf(lastJob('member_invitation')!.link);
    await tenancy.inviteMember(organizationId, email, 'admin', 'owner');
    const second = tokenOf(lastJob('member_invitation')!.link);
    expect(second).not.toBe(first);
    await expect(identity.activateAccount(first, STRONG)).rejects.toMatchObject({
      response: { code: 'INVALID_TOKEN' },
    });
    await expect(identity.activateAccount(second, STRONG)).resolves.toEqual({ accepted: true });
  });

  it('utilisateur déjà activé : email sans jeton, lien vers /login', async () => {
    const email = emailOf('already');
    await identity.register({ email, password: STRONG });
    const before = await prisma.userToken.count({ where: { user: { email } } });
    await tenancy.inviteMember(organizationId, email, 'member', 'owner');
    const job = lastJob('member_invitation')!;
    expect(job.link).toBe('https://sign.test/login');
    expect(await prisma.userToken.count({ where: { user: { email } } })).toBe(before);
  });
});

describe('mot de passe oublié', () => {
  it('email inconnu -> accepté sans job', async () => {
    await expect(identity.forgotPassword(emailOf('ghost'))).resolves.toEqual({ accepted: true });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('reset-password : ancienne session révoquée, nouveau mot de passe accepté', async () => {
    const email = emailOf('reset');
    await identity.register({ email, password: STRONG });
    const session = await identity.login(email, STRONG);

    await identity.forgotPassword(email);
    const job = lastJob('password_reset')!;
    expect(job).toMatchObject({ email, locale: 'fr' });
    expect(job.link).toMatch(/^https:\/\/sign\.test\/reset-password\?token=/);
    const raw = tokenOf(job.link);
    const row = await prisma.userToken.findUnique({ where: { tokenHash: sha256(raw) } });
    expect(row!.purpose).toBe('password_reset');
    const minutes = (row!.expiresAt.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(59);
    expect(minutes).toBeLessThanOrEqual(60);

    await expect(identity.resetPassword(raw, 'another-strong-pass')).resolves.toEqual({
      accepted: true,
    });
    const s = await prisma.session.findFirst({
      where: { tokenHash: sha256(session.sessionToken) },
    });
    expect(s!.revokedAt).not.toBeNull();
    await expect(identity.login(email, STRONG)).rejects.toThrow();
    await expect(identity.login(email, 'another-strong-pass')).resolves.toBeDefined();
    await expect(identity.resetPassword(raw, 'yet-another-pass')).rejects.toMatchObject({
      response: { code: 'INVALID_TOKEN' },
    });
  });

  it('un jeton d\'activation ne peut pas réinitialiser, et inversement', async () => {
    const email = emailOf('purpose');
    await tenancy.inviteMember(organizationId, email, 'member', 'owner');
    const raw = tokenOf(lastJob('member_invitation')!.link);
    await expect(identity.resetPassword(raw, STRONG)).rejects.toMatchObject({
      response: { code: 'INVALID_TOKEN' },
    });
  });
});

describe('jetons résiduels', () => {
  const invalid = { response: { code: 'INVALID_TOKEN' } };

  it('reset puis ancien lien d\'activation -> INVALID_TOKEN', async () => {
    const email = emailOf('stale-act');
    await tenancy.inviteMember(organizationId, email, 'member', 'owner');
    const act = tokenOf(lastJob('member_invitation')!.link);
    await identity.forgotPassword(email);
    const reset = tokenOf(lastJob('password_reset')!.link);
    await expect(identity.resetPassword(reset, STRONG)).resolves.toEqual({ accepted: true });
    await expect(identity.activateAccount(act, 'attacker-password-1')).rejects.toMatchObject(invalid);
    await expect(identity.login(email, STRONG)).resolves.toBeDefined();
  });

  it('activation puis jeton de reset préexistant -> INVALID_TOKEN', async () => {
    const email = emailOf('stale-reset');
    await tenancy.inviteMember(organizationId, email, 'member', 'owner');
    const act = tokenOf(lastJob('member_invitation')!.link);
    await identity.forgotPassword(email);
    const reset = tokenOf(lastJob('password_reset')!.link);
    await expect(identity.activateAccount(act, STRONG)).resolves.toEqual({ accepted: true });
    await expect(identity.resetPassword(reset, 'attacker-password-1')).rejects.toMatchObject(invalid);
  });

  it('jeton d\'activation pour un utilisateur ayant déjà un mot de passe -> INVALID_TOKEN', async () => {
    const email = emailOf('has-pass');
    await tenancy.inviteMember(organizationId, email, 'member', 'owner');
    const act = tokenOf(lastJob('member_invitation')!.link);
    await prisma.user.update({ where: { email }, data: { passwordHash: 'x' } });
    await expect(identity.activateAccount(act, STRONG)).rejects.toMatchObject(invalid);
  });
});

describe('routes HTTP', () => {
  it('activate fonctionne avec NODE_ENV=production sans SIGNUP_ENABLED', async () => {
    const email = emailOf('prod');
    await tenancy.inviteMember(organizationId, email, 'member', 'owner');
    const raw = tokenOf(lastJob('member_invitation')!.link);

    process.env.NODE_ENV = 'production';
    delete process.env.SIGNUP_ENABLED;
    await boot();

    const bad = await post('/auth/activate', { token: 'nope', password: STRONG });
    expect(bad.status).toBe(400);
    expect(bad.json.code).toBe('INVALID_TOKEN');
    const short = await post('/auth/activate', { token: raw, password: 'court' });
    expect(short.status).toBe(400);
    expect(short.json.code).toBe('PASSWORD_TOO_SHORT');
    const ok = await post('/auth/activate', { token: raw, password: STRONG });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ accepted: true });
  });

  it('forgot-password -> toujours 200 { accepted: true }', async () => {
    await boot();
    const r = await post('/auth/forgot-password', { email: emailOf('nobody') });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ accepted: true });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('reset-password avec jeton invalide -> 400 INVALID_TOKEN', async () => {
    await boot();
    const r = await post('/auth/reset-password', { token: 'x', password: STRONG });
    expect(r.status).toBe(400);
    expect(r.json.code).toBe('INVALID_TOKEN');
  });
});
