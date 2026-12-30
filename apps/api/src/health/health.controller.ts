import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import { SkipThrottle } from '@nestjs/throttler';
import { SkipIdempotency } from '../common/decorators/skip-idempotency.decorator';

const CHECK_TIMEOUT_MS = 2000;

function withTimeout<T>(p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

async function check(fn: () => Promise<unknown>): Promise<'ok' | 'error'> {
  try {
    await withTimeout(Promise.resolve().then(fn));
    return 'ok';
  } catch {
    return 'error';
  }
}

/** Route publique (aucun guard) : ne touche aucune table tenant. */
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(QueueService) private readonly queue: QueueService,
  ) {}

  @Get()
  @SkipIdempotency()
  async health(@Res({ passthrough: true }) res: Response) {
    const [db, redis] = await Promise.all([
      check(() => this.prisma.$queryRaw`SELECT 1`),
      check(() => this.queue.ping()),
    ]);
    const ok = db === 'ok' && redis === 'ok';
    res.status(ok ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return { status: ok ? 'ok' : 'error', db, redis };
  }
}
