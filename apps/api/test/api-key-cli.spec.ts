import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { config } from 'dotenv';
import { Controller, Get, INestApplication, UseGuards } from '@nestjs/common';
import { Test } from '@nestjs/testing';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { ApiKeyAuthGuard } from '../src/common/guards/api-key-auth.guard';
import {
  OrgContext,
  OrgContextPayload,
} from '../src/common/decorators/org-context.decorator';
import { runApiKeyCli } from '../src/cli/api-key';

/** Sonde protégée par le garde de clé API, comme GET /api/v1/requests. */
@Controller('requests')
@UseGuards(ApiKeyAuthGuard)
class RequestsProbeController {
  @Get()
  list(@OrgContext() org: OrgContextPayload) {
    return { organization_id: org.organizationId };
  }
}

const RUN = `akcli${Date.now()}`;
const prisma = new PrismaService(ownerDb());
let app: INestApplication;
let base: string;
let orgId: string;
const orgName = `Org ${RUN}`;

async function cli(...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runApiKeyCli(prisma, argv, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

const get = (key: string) =>
  fetch(`${base}/requests`, { headers: { authorization: `Bearer ${key}` } });

function extractKey(stdout: string): string {
  const m = stdout.match(/gsk_[A-Za-z0-9_-]+/);
  expect(m).toBeTruthy();
  return m![0];
}
function extractId(stdout: string): string {
  const m = stdout.match(/^\s*id\s*: ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/m);
  expect(m).toBeTruthy();
  return m![1];
}

beforeAll(async () => {
  await prisma.$connect();
  orgId = (await prisma.organization.create({ data: { name: orgName } })).id;
  const mod = await Test.createTestingModule({
    controllers: [RequestsProbeController],
    providers: [{ provide: PrismaService, useValue: prisma }, ApiKeyAuthGuard],
  }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api/v1');
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost') + '/api/v1';
});

afterAll(async () => {
  await app?.close();
  await prisma.organization.deleteMany({ where: { name: { contains: RUN } } });
  await prisma.$disconnect();
});

describe('api-key CLI', () => {
  it('create : la clé imprimée authentifie la route protégée ; list sans hash ; revoke -> 401', async () => {
    const created = await cli('create', '--org', orgName, '--name', 'GoPaaS prod');
    expect(created.code).toBe(0);
    const key = extractKey(created.out);
    const id = extractId(created.out);

    const row = await prisma.apiCredential.findUniqueOrThrow({ where: { id } });
    expect(row.organizationId).toBe(orgId);
    expect(row.name).toBe('GoPaaS prod');
    expect(row.keyPrefix).toBe(key.slice(0, 12));
    expect(row.scopes).toEqual([]);
    expect(row.expiresAt).toBeNull();
    expect(created.out + created.err).not.toContain(row.keyHash);
    // 4 + 43 caractères base64url (32 octets)
    expect(key).toMatch(/^gsk_[A-Za-z0-9_-]{43}$/);

    const ok = await get(key);
    expect(ok.status).toBe(200);
    expect((await ok.json()).organization_id).toBe(orgId);

    const listed = await cli('list', '--org', orgName);
    expect(listed.code).toBe(0);
    expect(listed.out).toContain(id);
    expect(listed.out).toContain('GoPaaS prod');
    expect(listed.out).toContain(key.slice(0, 12));
    expect(listed.out).not.toContain(row.keyHash);
    expect(listed.out).not.toContain(key);

    const revoked = await cli('revoke', '--id', id);
    expect(revoked.code).toBe(0);
    expect((await get(key)).status).toBe(401);

    const first = (await prisma.apiCredential.findUniqueOrThrow({ where: { id } })).revokedAt;
    expect(first).not.toBeNull();
    const again = await cli('revoke', '--id', id);
    expect(again.code).toBe(0);
    const second = (await prisma.apiCredential.findUniqueOrThrow({ where: { id } })).revokedAt;
    expect(second!.getTime()).toBe(first!.getTime());
  });

  it('--org peut être l’identifiant de l’organisation', async () => {
    const r = await cli('create', '--org', orgId, '--name', 'par id');
    expect(r.code).toBe(0);
    expect((await get(extractKey(r.out))).status).toBe(200);
  });

  it('--expires-days positionne expiresAt', async () => {
    const r = await cli('create', '--org', orgName, '--name', 'exp', '--expires-days', '30');
    expect(r.code).toBe(0);
    const row = await prisma.apiCredential.findUniqueOrThrow({ where: { id: extractId(r.out) } });
    const days = (row.expiresAt!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
  });

  it('organisation inconnue -> code 1, rien créé', async () => {
    const before = await prisma.apiCredential.count();
    const r = await cli('create', '--org', `inconnue-${RUN}`, '--name', 'x');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/introuvable/i);
    expect(r.out).toBe('');
    expect(await prisma.apiCredential.count()).toBe(before);
  });

  it.each(['0', '-3', 'abc', '1.5'])('--expires-days %s refusé, rien créé', async (v) => {
    const before = await prisma.apiCredential.count({ where: { organizationId: orgId } });
    const r = await cli('create', '--org', orgName, '--name', 'x', `--expires-days=${v}`);
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(await prisma.apiCredential.count({ where: { organizationId: orgId } })).toBe(before);
  });

  it('usage et arguments invalides -> code 1 sur stderr', async () => {
    for (const argv of [[], ['nope'], ['create', '--org', orgName], ['revoke'], ['revoke', '--id', 'pas-un-uuid']]) {
      const r = await cli(...argv);
      expect(r.code).toBe(1);
      expect(r.out).toBe('');
      expect(r.err).toMatch(/Usage/);
    }
  });

  it('revoke d’un id inconnu -> code 1', async () => {
    const r = await cli('revoke', '--id', '00000000-0000-4000-8000-000000000000');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/introuvable/i);
  });
});
