import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { config } from 'dotenv';
import { Reflector } from '@nestjs/core';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { IdempotencyInterceptor } from '../src/common/interceptors/idempotency.interceptor';
import { WebhooksController } from '../src/webhooks/webhooks.controller';
import { RequestsController } from '../src/requests/requests.controller';

/**
 * I2 : le cache d'idempotence ne stocke aucun secret. Webhook register /
 * rotate-secret (whsec_…) : pas de cache ; send : `invitation_tokens` retiré
 * de la réponse stockée (le rejeu ne renvoie pas les jetons).
 */

const RUN = `idem${Date.now()}`;
const prisma = new PrismaService(ownerDb());
const RUNTIME_URL =
  'postgresql://gopaas_sign_app:gopaas_sign_app_dev@localhost:5432/gopaas_sign?schema=public';
const runtime = new PrismaService({ datasources: { db: { url: RUNTIME_URL } } });
const interceptor = new IdempotencyInterceptor(runtime, new Reflector());
let orgId: string;

function ctx(handler: (...a: unknown[]) => unknown, cls: object, key: string) {
  const response = { statusCode: 201 };
  const request = {
    method: 'POST',
    headers: { 'idempotency-key': key },
    org: { organizationId: orgId },
  };
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
  } as unknown as ExecutionContext;
}

async function invoke(
  handler: (...a: unknown[]) => unknown,
  cls: object,
  key: string,
  body: unknown,
) {
  let calls = 0;
  const next: CallHandler = {
    handle: () => {
      calls += 1;
      return of(body);
    },
  };
  const out = await lastValueFrom(await interceptor.intercept(ctx(handler, cls, key), next));
  await new Promise((r) => setTimeout(r, 150)); // écriture asynchrone du cache
  return { out, calls };
}

const stored = (key: string) =>
  prisma.idempotencyRecord.findUnique({
    where: { organizationId_key: { organizationId: orgId, key } },
  });

beforeAll(async () => {
  await prisma.$connect();
  await runtime.$connect();
  orgId = (await prisma.organization.create({ data: { name: `Org ${RUN}` } })).id;
});

afterAll(async () => {
  await prisma.idempotencyRecord.deleteMany({ where: { organizationId: orgId } });
  await prisma.organization.deleteMany({ where: { id: orgId } });
  await runtime.$disconnect();
  await prisma.$disconnect();
});

describe('cache d’idempotence sans secret', () => {
  const proto = WebhooksController.prototype;

  it.each([
    ['register', proto.register],
    ['rotate-secret', proto.rotate],
  ])('webhook %s : réponse (whsec_) jamais stockée', async (name, handler) => {
    const key = `${RUN}-${name}`;
    const body = { id: 'w1', secret: 'whsec_supersecret' };
    const r = await invoke(handler as never, WebhooksController, key, body);
    expect(r.out).toEqual(body);
    expect(await stored(key)).toBeNull();
  });

  it('send : invitation_tokens retirés du cache, rejeu sans jetons', async () => {
    const key = `${RUN}-send`;
    const handler = RequestsController.prototype.send as never;
    const body = {
      id: 'r1',
      status: 'sent',
      invitation_tokens: [{ recipient_id: 'a', token: 'tok_secret' }],
    };
    const first = await invoke(handler, RequestsController, key, body);
    expect(first.out).toEqual(body); // premier appel : jetons rendus
    const rec = await stored(key);
    expect(rec).not.toBeNull();
    expect(JSON.stringify(rec!.responseBody)).not.toContain('tok_secret');
    expect(rec!.responseBody).toEqual({ id: 'r1', status: 'sent' });

    const replay = await invoke(handler, RequestsController, key, body);
    expect(replay.calls).toBe(0);
    expect(replay.out).toEqual({ id: 'r1', status: 'sent' });
  });
});
