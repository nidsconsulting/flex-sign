import { afterAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { config } from 'dotenv';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { DEV_DATA_ENCRYPTION_KEY } from '@gopaas-sign/server-runtime';

config({ path: join(__dirname, '../../../.env') });

import { QUEUE_JOB_OPTIONS, QueueService } from '../src/queue/queue.service';

/**
 * A7 / C4 : les jobs email portent des secrets (OTP, liens d'invitation,
 * d'activation, de réinitialisation). Redis (AOF sur volume) ne doit ni les
 * conserver après envoi, ni les recevoir en clair.
 */
describe('rétention des jobs email', () => {
  it('supprimé dès l’envoi, échec conservé au plus 1 h', () => {
    expect(QUEUE_JOB_OPTIONS.email.removeOnComplete).toBe(true);
    const onFail = QUEUE_JOB_OPTIONS.email.removeOnFail as { age: number };
    expect(onFail.age).toBeGreaterThan(0);
    expect(onFail.age).toBeLessThanOrEqual(3600);
  });
});

describe('charge utile email dans Redis', () => {
  const previous = process.env.DATA_ENCRYPTION_KEY;
  const service = (() => {
    process.env.DATA_ENCRYPTION_KEY = DEV_DATA_ENCRYPTION_KEY;
    return new QueueService();
  })();
  const conn = new IORedis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
    maxRetriesPerRequest: null,
  });
  const queue = new Queue('email', { connection: conn });
  const jobId = `retention_test_${Date.now()}`;

  afterAll(async () => {
    await (await queue.getJob(jobId))?.remove().catch(() => undefined);
    await queue.close();
    conn.disconnect();
    await service.onModuleDestroy();
    process.env.DATA_ENCRYPTION_KEY = previous;
  });

  it('OTP et lien jamais en clair dans le job stocké', async () => {
    await service.enqueue(
      'email',
      'otp',
      { email: 'x@retention.test', otp: '654321', link: 'https://s/sign/tok_secret' },
      jobId,
    );
    const stored = await conn.hgetall(`bull:email:${jobId}`);
    expect(stored.data).toBeTruthy();
    expect(stored.data).not.toContain('654321');
    expect(stored.data).not.toContain('tok_secret');
    expect(JSON.parse(stored.data).sealed).toMatch(/^v1:/);
    expect(JSON.parse(stored.opts).removeOnComplete).toBe(true);
  });
});
