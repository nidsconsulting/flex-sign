import { Worker } from 'bullmq';
import IORedis from 'ioredis';
import { assertProductionEnv, ProductionConfigError } from '@gopaas-sign/server-runtime';
import { processEmailJob } from './processors/email.processor';
import { processWebhookJob } from './processors/webhook.processor';

try {
  assertProductionEnv(process.env, 'worker');
} catch (err) {
  if (err instanceof ProductionConfigError) {
    // eslint-disable-next-line no-console
    console.error(err.problems.join('\n'));
    process.exit(1);
  }
  throw err;
}

const connection = new IORedis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
  maxRetriesPerRequest: null,
});

// La finalisation (PDF signé, preuve) est faite par l'API, de façon synchrone
// et rejouable (FinalizationService) : plus de files `pdf` / `evidence`.
const workers = [
  new Worker('email', processEmailJob, { connection }),
  new Worker('webhook', processWebhookJob, { connection }),
];

for (const w of workers) {
  w.on('completed', (job) => {
    // eslint-disable-next-line no-console
    console.log(`[${w.name}] completed ${job.id}`);
  });
  w.on('failed', (job, err) => {
    // eslint-disable-next-line no-console
    console.error(`[${w.name}] failed ${job?.id}:`, err.message);
  });
}

// eslint-disable-next-line no-console
console.log('GoPaaS Sign worker started (email, webhook)');

async function shutdown() {
  await Promise.all(workers.map((w) => w.close()));
  connection.disconnect();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
