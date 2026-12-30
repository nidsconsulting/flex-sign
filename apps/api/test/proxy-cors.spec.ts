import { afterAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { Controller, Get, INestApplication, Req } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { configureApp } from '../src/bootstrap/configure-app';

@Controller('probe')
class ProbeController {
  @Get('ip')
  ip(@Req() req: { ip: string }) {
    return { ip: req.ip };
  }
}

const apps: INestApplication[] = [];

async function start(env: Record<string, string>): Promise<string> {
  const moduleRef = await Test.createTestingModule({
    controllers: [ProbeController],
  }).compile();
  const app = moduleRef.createNestApplication();
  configureApp(app, env as NodeJS.ProcessEnv);
  await app.listen(0);
  apps.push(app);
  return (await app.getUrl()).replace('[::1]', 'localhost');
}

afterAll(async () => {
  await Promise.all(apps.map((a) => a.close()));
});

describe('trust proxy', () => {
  it('TRUST_PROXY_HOPS=2 : ignore les entrées XFF forgées par le client', async () => {
    const base = await start({ TRUST_PROXY_HOPS: '2' });
    const res = await fetch(`${base}/api/v1/probe/ip`, {
      headers: { 'X-Forwarded-For': '6.6.6.6, 1.2.3.4, 10.0.0.1' },
    });
    expect((await res.json()).ip).toBe('1.2.3.4');
  });

  it('TRUST_PROXY_HOPS invalide : refus au démarrage', async () => {
    for (const bad of ['-1', '1.5', 'deux']) {
      await expect(start({ TRUST_PROXY_HOPS: bad })).rejects.toThrow(/TRUST_PROXY_HOPS/);
    }
  });

  it('sans TRUST_PROXY_HOPS : XFF est ignoré', async () => {
    const base = await start({});
    const res = await fetch(`${base}/api/v1/probe/ip`, {
      headers: { 'X-Forwarded-For': '6.6.6.6, 1.2.3.4' },
    });
    const { ip } = await res.json();
    expect(ip).not.toBe('6.6.6.6');
    expect(ip).not.toBe('1.2.3.4');
  });
});

describe('CORS strict en production', () => {
  const prod = {
    NODE_ENV: 'production',
    CORS_ORIGIN: 'https://app.example',
    TRUST_PROXY_HOPS: '2',
  };

  it("refuse une origine inconnue (pas d'Access-Control-Allow-Origin)", async () => {
    const base = await start(prod);
    const res = await fetch(`${base}/api/v1/probe/ip`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('autorise une origine listée', async () => {
    const base = await start(prod);
    const res = await fetch(`${base}/api/v1/probe/ip`, {
      headers: { Origin: 'https://app.example' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBe('https://app.example');
  });

  it('production sans CORS_ORIGIN : aucune origine autorisée', async () => {
    const base = await start({ NODE_ENV: 'production' });
    const res = await fetch(`${base}/api/v1/probe/ip`, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});
