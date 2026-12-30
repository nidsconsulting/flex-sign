import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { HealthController } from '../src/health/health.controller';
import { PrismaService } from '../src/prisma/prisma.service';
import { QueueService } from '../src/queue/queue.service';
import { IdempotencyInterceptor } from '../src/common/interceptors/idempotency.interceptor';
import { configureApp } from '../src/bootstrap/configure-app';

const state = { dbOk: true, redisOk: true };

let app: INestApplication;
let base: string;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [HealthController],
    providers: [
      {
        provide: PrismaService,
        useValue: {
          $queryRaw: async () => {
            if (!state.dbOk) throw new Error('db down');
            return [{ '?column?': 1 }];
          },
        },
      },
      {
        provide: QueueService,
        useValue: {
          ping: async () => {
            if (!state.redisOk) throw new Error('redis down');
          },
        },
      },
      Reflector,
      // Intercepteur global réel : la santé ne doit pas y toucher la base.
      { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    ],
  }).compile();
  app = moduleRef.createNestApplication();
  configureApp(app, {} as NodeJS.ProcessEnv);
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
});

afterAll(async () => {
  await app?.close();
});

describe('GET /api/v1/health', () => {
  it('200 quand db et redis répondent', async () => {
    state.dbOk = true;
    state.redisOk = true;
    const res = await fetch(`${base}/api/v1/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', db: 'ok', redis: 'ok' });
  });

  it('503 quand le PING Redis échoue', async () => {
    state.dbOk = true;
    state.redisOk = false;
    const res = await fetch(`${base}/api/v1/health`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'error', db: 'ok', redis: 'error' });
  });

  it('503 quand SELECT 1 échoue', async () => {
    state.dbOk = false;
    state.redisOk = true;
    const res = await fetch(`${base}/api/v1/health`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'error', db: 'error', redis: 'ok' });
  });
});
