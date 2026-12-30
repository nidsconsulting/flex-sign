import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { config } from 'dotenv';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { QUEUE_JOB_OPTIONS, QueueService } from '../src/queue/queue.service';
import { runWebhookRedeliverCli } from '../src/cli/webhook-redeliver';

/**
 * I3 : fenêtre de réessai webhook de plusieurs heures, mise en file qui
 * échoue franchement (Redis indisponible), et CLI de remise en file des
 * livraisons `pending` / `failed`.
 */

const RUN = `redel${Date.now()}`;

describe('planning de réessai webhook', () => {
  it('≈10 tentatives, backoff exponentiel couvrant plusieurs heures', () => {
    const o = QUEUE_JOB_OPTIONS.webhook;
    expect(o.attempts).toBeGreaterThanOrEqual(10);
    const backoff = o.backoff as { type: string; delay: number };
    expect(backoff.type).toBe('exponential');
    // Délai avant la tentative n+1 : delay × 2^(n-1).
    let total = 0;
    for (let n = 1; n < o.attempts!; n += 1) total += backoff.delay * 2 ** (n - 1);
    expect(total).toBeGreaterThanOrEqual(6 * 3600_000);
    expect(total).toBeLessThanOrEqual(12 * 3600_000);
  });
});

describe('Redis indisponible', () => {
  it('enqueue lève QUEUE_UNAVAILABLE au lieu de perdre le job', async () => {
    const previous = process.env.REDIS_URL;
    process.env.REDIS_URL = 'redis://127.0.0.1:6399';
    const service = new QueueService();
    process.env.REDIS_URL = previous;
    try {
      await expect(
        service.enqueue('webhook', 'deliver', { organizationId: 'o', deliveryId: 'd' }, 'x'),
      ).rejects.toMatchObject({ response: { code: 'QUEUE_UNAVAILABLE' } });
    } finally {
      await Promise.race([
        service.onModuleDestroy().catch(() => undefined),
        new Promise((r) => setTimeout(r, 2000)),
      ]);
    }
  }, 20_000);
});

describe('QueueService.requeue', () => {
  const service = new QueueService();
  const conn = new IORedis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
    maxRetriesPerRequest: null,
  });
  const queue = new Queue('webhook', { connection: conn });
  const jobId = `delivery_${RUN}`;

  afterAll(async () => {
    await (await queue.getJob(jobId))?.remove().catch(() => undefined);
    await queue.close();
    conn.disconnect();
    await service.onModuleDestroy();
  });

  it('pas de doublon d’un job en attente (Redis réel)', async () => {
    const data = { organizationId: 'o', deliveryId: RUN };
    expect(await service.requeue('webhook', 'deliver', data, jobId)).toBe('queued');
    expect(await service.requeue('webhook', 'deliver', data, jobId)).toBe('already_queued');
    expect(await queue.getJob(jobId)).toBeTruthy();
  });

  it('job en échec resté dans Redis : retiré puis remis en file', async () => {
    const calls: string[] = [];
    const fakeQueue = {
      getJob: async () => ({
        getState: async () => 'failed',
        remove: async () => void calls.push('remove'),
      }),
      add: async (_n: string, _d: unknown, o: { jobId: string }) => void calls.push(`add:${o.jobId}`),
    };
    const queues = (service as unknown as { queues: Map<string, unknown> }).queues;
    const realQueue = queues.get('webhook');
    queues.set('webhook', fakeQueue);
    expect(await service.requeue('webhook', 'deliver', {}, 'delivery_x')).toBe('queued');
    queues.set('webhook', realQueue);
    expect(calls).toEqual(['remove', 'add:delivery_x']);
  });
});

describe('CLI webhook-redeliver', () => {
  const prisma = new PrismaService(ownerDb());
  let orgId: string;
  const ids: Record<string, string> = {};
  const REQ = '11111111-2222-4333-8444-555555555555';

  beforeAll(async () => {
    await prisma.$connect();
    orgId = (await prisma.organization.create({ data: { name: `Org ${RUN}` } })).id;
    const ep = await prisma.webhookEndpoint.create({
      data: { organizationId: orgId, url: 'https://hooks.example.com/r', secretHash: 'x', secretHint: 'whsec_x' },
    });
    const mk = (status: 'pending' | 'failed' | 'delivered', requestId: string) =>
      prisma.webhookDelivery.create({
        data: {
          organizationId: orgId,
          endpointId: ep.id,
          eventId: crypto.randomUUID(),
          eventType: 'request.completed',
          payload: { data: { request_id: requestId } },
          status,
          attempts: status === 'failed' ? 10 : 0,
        },
      });
    ids.pending = (await mk('pending', REQ)).id;
    ids.failed = (await mk('failed', REQ)).id;
    ids.delivered = (await mk('delivered', REQ)).id;
    ids.other = (await mk('failed', crypto.randomUUID())).id;
  });

  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await prisma.$disconnect();
  });

  function harness() {
    const queued: string[] = [];
    const out: string[] = [];
    const err: string[] = [];
    return {
      queued,
      out,
      err,
      io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
      deps: {
        prisma,
        requeue: async (_org: string, deliveryId: string) => {
          queued.push(deliveryId);
          return 'queued' as const;
        },
      },
    };
  }

  it('usage : une seule option, identifiants valides', async () => {
    const h = harness();
    expect(await runWebhookRedeliverCli(h.deps, [], h.io)).toBe(1);
    expect(await runWebhookRedeliverCli(h.deps, ['--request', 'x'], h.io)).toBe(1);
    expect(await runWebhookRedeliverCli(h.deps, ['--pending', '--delivery', ids.failed], h.io)).toBe(1);
    expect(h.err.join('\n')).toMatch(/Usage/);
    expect(h.queued).toEqual([]);
  });

  it('--request : pending et failed de la demande, failed repassé pending', async () => {
    const h = harness();
    expect(await runWebhookRedeliverCli(h.deps, ['--request', REQ], h.io)).toBe(0);
    expect(h.queued.sort()).toEqual([ids.pending, ids.failed].sort());
    const failed = await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: ids.failed } });
    expect(failed.status).toBe('pending');
    expect(h.out.join('\n')).toMatch(/2/);
  });

  it('--delivery : livraison déjà livrée non renvoyée', async () => {
    const h = harness();
    expect(await runWebhookRedeliverCli(h.deps, ['--delivery', ids.delivered], h.io)).toBe(0);
    expect(h.queued).toEqual([]);
    expect(await runWebhookRedeliverCli(h.deps, ['--delivery', ids.other], h.io)).toBe(0);
    expect(h.queued).toEqual([ids.other]);
  });

  it('--pending : toutes les livraisons pending', async () => {
    const h = harness();
    expect(await runWebhookRedeliverCli(h.deps, ['--pending'], h.io)).toBe(0);
    expect(h.queued).toEqual(expect.arrayContaining([ids.pending, ids.failed, ids.other]));
    expect(h.queued).not.toContain(ids.delivered);
  });
});
