import {
  Injectable,
  Logger,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { JobsOptions, Queue } from 'bullmq';
import IORedis from 'ioredis';
import { sealEmailJobSecrets } from '@gopaas-sign/server-runtime';

export type QueueName = 'email' | 'webhook';

const DEFAULT_JOB_OPTIONS: JobsOptions = {
  removeOnComplete: 1000,
  removeOnFail: 5000,
  attempts: 5,
  backoff: { type: 'exponential', delay: 2000 },
};

/**
 * Options par file. `email` : les jobs portent des secrets (scellés, voir
 * `sealEmailJobSecrets`) ; supprimés dès l'envoi, conservés au plus 1 h en
 * échec pour le diagnostic (Redis persiste son AOF sur disque).
 */
export const QUEUE_JOB_OPTIONS: Record<QueueName, JobsOptions> = {
  email: {
    ...DEFAULT_JOB_OPTIONS,
    removeOnComplete: true,
    removeOnFail: { age: 3600 },
  },
  // Webhook : 10 tentatives, délai 1 min × 2^(n-1) entre deux tentatives
  // (1, 2, 4, 8, 16, 32, 64, 128, 256 min) : ≈ 8 h 30 au total, de quoi
  // couvrir une indisponibilité du récepteur ou une maintenance.
  webhook: {
    ...DEFAULT_JOB_OPTIONS,
    attempts: 10,
    backoff: { type: 'exponential', delay: 60_000 },
  },
};

/** États d'un job BullMQ encore à traiter (pas de doublon à la remise en file). */
const LIVE_STATES = new Set(['waiting', 'delayed', 'active', 'prioritized', 'waiting-children']);

const queueUnavailable = (err: unknown) =>
  new ServiceUnavailableException({
    code: 'QUEUE_UNAVAILABLE',
    message: `Job queue unavailable: ${(err as Error)?.message ?? String(err)}`,
  });

const READY_TIMEOUT_MS = 5000;

@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly logger = new Logger(QueueService.name);
  private readonly connection: IORedis;
  private readonly queues = new Map<QueueName, Queue>();

  constructor() {
    this.connection = new IORedis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
      maxRetriesPerRequest: null,
      lazyConnect: true,
    });
    for (const name of Object.keys(QUEUE_JOB_OPTIONS) as QueueName[]) {
      this.queues.set(
        name,
        new Queue(name, {
          connection: this.connection,
          defaultJobOptions: QUEUE_JOB_OPTIONS[name],
        }),
      );
    }
  }

  /**
   * Met un job en file. Lève `503 QUEUE_UNAVAILABLE` si Redis est injoignable
   * (plus de faux identifiant : un job n'est jamais perdu en silence). Les
   * appelants postérieurs à un commit journalisent et laissent l'état en base
   * (livraison webhook `pending`, reprise par `webhook-redeliver`).
   */
  async enqueue(
    queue: QueueName,
    name: string,
    data: Record<string, unknown>,
    jobId?: string,
  ): Promise<string> {
    const q = await this.queueReady(queue);
    const payload = queue === 'email' ? sealEmailJobSecrets(data, process.env) : data;
    try {
      const job = await q.add(name, payload, jobId ? { jobId } : undefined);
      return String(job.id);
    } catch (err) {
      throw queueUnavailable(err);
    }
  }

  /**
   * Remise en file d'exploitation (CLI `webhook-redeliver`) : ne double pas
   * un job encore en attente ; remplace un job terminé ou en échec resté dans
   * Redis (BullMQ ignorerait sinon un `add` avec le même identifiant).
   */
  async requeue(
    queue: QueueName,
    name: string,
    data: Record<string, unknown>,
    jobId: string,
  ): Promise<'queued' | 'already_queued'> {
    const q = await this.queueReady(queue);
    const existing = await q.getJob(jobId);
    if (existing) {
      if (LIVE_STATES.has(await existing.getState())) return 'already_queued';
      await existing.remove();
    }
    await q.add(name, queue === 'email' ? sealEmailJobSecrets(data, process.env) : data, {
      jobId,
    });
    return 'queued';
  }

  private async queueReady(queue: QueueName): Promise<Queue> {
    try {
      await this.ready();
    } catch (err) {
      this.logger.error(`Redis unavailable (queue ${queue}): ${(err as Error).message}`);
      throw queueUnavailable(err);
    }
    return this.queues.get(queue)!;
  }

  /** Sonde de santé : PING sur la connexion partagée. */
  async ping(): Promise<void> {
    await this.ready();
    await this.connection.ping();
  }

  /**
   * Connexion prête : la démarre si besoin, sinon attend la connexion en
   * cours (les files l'ouvrent dès leur création) au plus READY_TIMEOUT_MS.
   */
  private async ready(): Promise<void> {
    const status = this.connection.status;
    if (status === 'ready') return;
    if (status === 'wait' || status === 'end' || status === 'close') {
      await this.connection.connect();
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Redis not ready (${this.connection.status})`));
      }, READY_TIMEOUT_MS);
      const onReady = () => {
        cleanup();
        resolve();
      };
      const cleanup = () => {
        clearTimeout(timer);
        this.connection.off('ready', onReady);
      };
      this.connection.on('ready', onReady);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
    this.connection.disconnect();
  }
}
