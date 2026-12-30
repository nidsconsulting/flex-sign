import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { IdentityController } from '../src/identity/identity.controller';
import { IdentityService } from '../src/identity/identity.service';
import { TenancyController } from '../src/tenancy/tenancy.controller';
import { TenancyService } from '../src/tenancy/tenancy.service';
import { SessionAuthGuard } from '../src/common/guards/session-auth.guard';
import { CombinedAuthGuard } from '../src/common/guards/combined-auth.guard';
import { GlobalExceptionFilter } from '../src/common/filters/global-exception.filter';

const identity = {
  register: vi.fn(async () => ({
    userId: 'u1',
    organizationId: 'o1',
    email: 'a@b.test',
  })),
  login: vi.fn(async () => ({
    sessionToken: 'tok',
    expiresAt: new Date(Date.now() + 1000),
    userId: 'u1',
  })),
};
const tenancy = {
  createOrganization: vi.fn(async () => ({ id: 'o2', name: 'X' })),
  inviteMember: vi.fn(async () => ({ id: 'm1' })),
};
const allowAll = { canActivate: (ctx: any) => {
  ctx.switchToHttp().getRequest().org = { userId: 'u1', organizationId: 'o1' };
  return true;
} };

let app: INestApplication;
let base: string;
const saved = { ...process.env };

async function boot() {
  const mod = await Test.createTestingModule({
    controllers: [IdentityController, TenancyController],
    providers: [
      { provide: IdentityService, useValue: identity },
      { provide: TenancyService, useValue: tenancy },
    ],
  })
    .overrideGuard(SessionAuthGuard)
    .useValue(allowAll)
    .overrideGuard(CombinedAuthGuard)
    .useValue(allowAll)
    .compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.use(cookieParser());
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost') + '/api/v1';
}

async function post(path: string, body: unknown) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

const registerBody = {
  email: 'a@b.test',
  password: 'correct-horse-battery',
  organization_name: 'Org',
};

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.SIGNUP_ENABLED;
});
afterEach(async () => {
  await app?.close();
  process.env = { ...saved };
});

describe('inscription fermée en production', () => {
  beforeEach(async () => {
    process.env.NODE_ENV = 'production';
    await boot();
  });

  it('register -> 403 SIGNUP_DISABLED', async () => {
    const r = await post('/auth/register', registerBody);
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('SIGNUP_DISABLED');
    expect(identity.register).not.toHaveBeenCalled();
  });

  it('POST /organizations -> 403 SIGNUP_DISABLED', async () => {
    const r = await post('/organizations', { name: 'Nouvelle' });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('SIGNUP_DISABLED');
    expect(tenancy.createOrganization).not.toHaveBeenCalled();
  });

  it('les invitations restent actives', async () => {
    const r = await post('/organizations/invitations', { email: 'x@y.test' });
    expect(r.status).toBe(201);
  });

  it('GET /auth/options -> signup_enabled false', async () => {
    const res = await fetch(base + '/auth/options');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ signup_enabled: false });
  });
});

describe('inscription ouverte', () => {
  it('SIGNUP_ENABLED=true en production -> register fonctionne', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SIGNUP_ENABLED = 'true';
    await boot();
    const r = await post('/auth/register', registerBody);
    expect(r.status).toBe(201);
    const res = await fetch(base + '/auth/options');
    expect(await res.json()).toEqual({ signup_enabled: true });
  });

  it('hors production -> ouverte par défaut', async () => {
    process.env.NODE_ENV = 'development';
    await boot();
    const r = await post('/auth/register', registerBody);
    expect(r.status).toBe(201);
  });
});
