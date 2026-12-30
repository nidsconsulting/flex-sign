import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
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

/** Sonde : route authentifiée par CombinedAuthGuard qui renvoie le contexte résolu. */
@Controller('probe')
@UseGuards(CombinedAuthGuard)
class OrgProbeController {
  @Get()
  get(@OrgContext() org: OrgContextPayload) {
    return { organization_id: org.organizationId, role: org.role ?? null };
  }
}

const RUN = `orgctx${Date.now()}`;
const PASSWORD = 'correct-horse-battery';
const emailOf = (n: string) => `${RUN}-${n}@orgctx.test`;

const prisma = new PrismaService(ownerDb());
const identity = new IdentityService(prisma);
let passwordHash: string;
const orgIds: string[] = [];

let app: INestApplication;
let base: string;

async function boot() {
  const mod = await Test.createTestingModule({
    controllers: [IdentityController, OrgProbeController],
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
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost') + '/api/v1';
}

async function org(name: string) {
  const o = await prisma.organization.create({ data: { name: `Org ${RUN} ${name}` } });
  orgIds.push(o.id);
  return o.id;
}

async function user(name: string, memberships: Array<{ orgId: string; role: 'owner' | 'admin' | 'member'; archived?: boolean }>) {
  const u = await prisma.user.create({ data: { email: emailOf(name), passwordHash } });
  for (const [i, m] of memberships.entries()) {
    await prisma.membership.create({
      data: {
        organizationId: m.orgId,
        userId: u.id,
        role: m.role,
        archivedAt: m.archived ? new Date() : null,
        // ordre de création déterministe pour le choix par défaut
        createdAt: new Date(Date.now() - (memberships.length - i) * 1000),
      },
    });
  }
  return u;
}

async function login(name: string): Promise<string> {
  const res = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: emailOf(name), password: PASSWORD }),
  });
  expect(res.status).toBe(201);
  return res.headers.getSetCookie().find((c) => c.startsWith('session='))!.split(';')[0];
}

async function probe(cookie: string, orgHeader?: string) {
  const headers: Record<string, string> = { cookie };
  if (orgHeader !== undefined) headers['x-organization-id'] = orgHeader;
  const res = await fetch(`${base}/probe`, { headers });
  return { status: res.status, json: await res.json() };
}

beforeAll(async () => {
  await prisma.$connect();
  passwordHash = await argon2.hash(PASSWORD, { type: argon2.argon2id });
  await boot();
});

afterAll(async () => {
  await app?.close();
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.$disconnect();
});

describe('contexte d’organisation par en-tête x-organization-id (session)', () => {
  it('en-tête vers une organisation dont l’utilisateur n’est pas membre -> 403 ORG_ACCESS_DENIED', async () => {
    const x = await org('x1');
    const y = await org('y1');
    await user('a', [{ orgId: x, role: 'member' }]);
    const cookie = await login('a');
    const r = await probe(cookie, y);
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('ORG_ACCESS_DENIED');
  });

  it('en-tête vers son organisation -> 200 avec son rôle dans cette organisation', async () => {
    const x = await org('x2');
    await user('b', [{ orgId: x, role: 'member' }]);
    const cookie = await login('b');
    const r = await probe(cookie, x);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ organization_id: x, role: 'member' });
  });

  it('le rôle suit l’organisation désignée par l’en-tête', async () => {
    const x = await org('x3');
    const y = await org('y3');
    await user('c', [
      { orgId: x, role: 'member' },
      { orgId: y, role: 'admin' },
    ]);
    const cookie = await login('c');
    expect((await probe(cookie, x)).json).toEqual({ organization_id: x, role: 'member' });
    expect((await probe(cookie, y)).json).toEqual({ organization_id: y, role: 'admin' });
  });

  it('membership archivée -> 403 ORG_ACCESS_DENIED', async () => {
    const x = await org('x4');
    const y = await org('y4');
    await user('d', [
      { orgId: x, role: 'member' },
      { orgId: y, role: 'admin', archived: true },
    ]);
    const cookie = await login('d');
    const r = await probe(cookie, y);
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('ORG_ACCESS_DENIED');
  });

  it('en-tête mal formé -> 403 ORG_ACCESS_DENIED (jamais 500)', async () => {
    const x = await org('x5');
    await user('e', [{ orgId: x, role: 'member' }]);
    const cookie = await login('e');
    for (const bad of ['not-a-uuid', `${x}, ${randomUUID()}`, "' OR 1=1 --"]) {
      const r = await probe(cookie, bad);
      expect(r.status, bad).toBe(403);
      expect(r.json.code, bad).toBe('ORG_ACCESS_DENIED');
    }
  });

  it('sans en-tête -> organisation de la plus ancienne membership active, avec son rôle', async () => {
    const x = await org('x6');
    const y = await org('y6');
    await user('f', [
      { orgId: x, role: 'admin' },
      { orgId: y, role: 'member' },
    ]);
    const cookie = await login('f');
    const r = await probe(cookie);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ organization_id: x, role: 'admin' });
  });
});
