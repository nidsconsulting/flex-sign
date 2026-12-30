import { afterEach, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { IdentityController } from '../src/identity/identity.controller';
import { IdentityService } from '../src/identity/identity.service';
import { PublicSigningController } from '../src/public-signing/public-signing.controller';
import { PublicSigningService } from '../src/public-signing/public-signing.service';
import { HealthController } from '../src/health/health.controller';
import { PrismaService } from '../src/prisma/prisma.service';
import { QueueService } from '../src/queue/queue.service';
import { SessionAuthGuard } from '../src/common/guards/session-auth.guard';
import { SignupEnabledGuard } from '../src/common/guards/signup-enabled.guard';
import { AppThrottlingModule } from '../src/common/throttling/throttling';
import { configureApp } from '../src/bootstrap/configure-app';

const allow = { canActivate: () => true };
const SID_A = '11111111-1111-4111-8111-111111111111';
const SID_B = '22222222-2222-4222-8222-222222222222';

const apps: INestApplication[] = [];
const saved = { ...process.env };

async function start(env: Record<string, string | undefined> = {}) {
  for (const k of ['NODE_ENV', 'THROTTLE_DISABLED']) delete process.env[k];
  Object.assign(process.env, env);
  const moduleRef = await Test.createTestingModule({
    imports: [AppThrottlingModule],
    controllers: [IdentityController, PublicSigningController, HealthController],
    providers: [
      {
        provide: IdentityService,
        useValue: {
          login: async () => {
            const { UnauthorizedException } = await import('@nestjs/common');
            throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'no' });
          },
        },
      },
      {
        provide: PublicSigningService,
        useValue: { requestOtp: async () => ({ sent: true }), verifyOtp: async () => ({}) },
      },
      { provide: PrismaService, useValue: { $queryRaw: async () => [1] } },
      { provide: QueueService, useValue: { ping: async () => undefined } },
    ],
  })
    .overrideGuard(SessionAuthGuard)
    .useValue(allow)
    .overrideGuard(SignupEnabledGuard)
    .useValue(allow)
    .compile();
  const app = moduleRef.createNestApplication();
  configureApp(app, {} as NodeJS.ProcessEnv);
  await app.listen(0);
  apps.push(app);
  return (await app.getUrl()).replace('[::1]', 'localhost') + '/api/v1';
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((a) => a.close()));
  for (const k of ['NODE_ENV', 'THROTTLE_DISABLED']) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const post = (url: string, body: unknown = {}) =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

const creds = { email: 'a@b.test', password: 'whatever-password' };

describe('limitation de débit', () => {
  it('11e login en 60 s : 429 RATE_LIMITED', async () => {
    const base = await start();
    for (let i = 0; i < 10; i++) {
      expect((await post(`${base}/auth/login`, creds)).status).toBe(401);
    }
    const res = await post(`${base}/auth/login`, creds);
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe('RATE_LIMITED');
  });

  it.each(['forgot-password', 'reset-password', 'activate', 'mfa/challenge', 'mfa/verify'])(
    'auth/%s est limité à 10 / 60 s',
    async (route) => {
      const base = await start();
      let last = 0;
      for (let i = 0; i < 11; i++) last = (await post(`${base}/auth/${route}`, {})).status;
      expect(last).toBe(429);
    },
  );

  it('4e otp/request sur la même session : 429 ; une autre session est épargnée', async () => {
    const base = await start();
    for (let i = 0; i < 3; i++) {
      expect((await post(`${base}/public/sessions/${SID_A}/otp/request`)).status).toBe(201);
    }
    const res = await post(`${base}/public/sessions/${SID_A}/otp/request`);
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe('RATE_LIMITED');
    expect((await post(`${base}/public/sessions/${SID_B}/otp/request`)).status).toBe(201);
  });

  it('un id en majuscules partage le seau de la session en minuscules', async () => {
    const base = await start();
    const withLetters = 'abcdefab-1111-4111-8111-abcdefabcdef';
    for (let i = 0; i < 3; i++) await post(`${base}/public/sessions/${withLetters}/otp/request`);
    expect(
      (await post(`${base}/public/sessions/${withLetters.toUpperCase()}/otp/request`)).status,
    ).toBe(429);
  });

  it('les routes OTP restent soumises à la limite IP globale (300 / 60 s)', async () => {
    const base = await start();
    let last = 0;
    for (let i = 0; i < 301; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      last = (await post(`${base}/public/sessions/${id}/otp/verify`, { otp: '1' })).status;
    }
    expect(last).toBe(429);
  });

  it('les ids non UUID ne créent pas chacun leur seau (clés par IP)', async () => {
    const base = await start();
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push((await post(`${base}/public/sessions/junk-${i}/otp/request`)).status);
    }
    expect(statuses[3]).toBe(429);
  });

  it('11e otp/verify sur la même session : 429', async () => {
    const base = await start();
    for (let i = 0; i < 10; i++) {
      expect((await post(`${base}/public/sessions/${SID_A}/otp/verify`, { otp: '123456' })).status).toBe(201);
    }
    expect((await post(`${base}/public/sessions/${SID_A}/otp/verify`, { otp: '123456' })).status).toBe(429);
    expect((await post(`${base}/public/sessions/${SID_B}/otp/verify`, { otp: '123456' })).status).toBe(201);
  });

  it('health est exclu de la limitation globale', async () => {
    const base = await start();
    for (let i = 0; i < 310; i++) {
      const res = await fetch(`${base}/health`);
      expect(res.status).toBe(200);
    }
  });

  it('THROTTLE_DISABLED=true désactive les limites hors production', async () => {
    const base = await start({ THROTTLE_DISABLED: 'true' });
    for (let i = 0; i < 15; i++) {
      expect((await post(`${base}/auth/login`, creds)).status).toBe(401);
    }
  });

  it('NODE_ENV=production + THROTTLE_DISABLED=true : le 11e login est quand même limité', async () => {
    const base = await start({ NODE_ENV: 'production', THROTTLE_DISABLED: 'true' });
    for (let i = 0; i < 10; i++) await post(`${base}/auth/login`, creds);
    expect((await post(`${base}/auth/login`, creds)).status).toBe(429);
  });
});
