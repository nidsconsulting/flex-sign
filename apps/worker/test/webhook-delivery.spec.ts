import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createGuardedLookup, type Resolver } from '../src/webhook-lookup';
import { postWebhook } from '../src/processors/webhook.processor';

function fakeResolver(addresses: string[]): Resolver {
  return (_host, _opts, cb) =>
    cb(
      null,
      addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
    );
}

function run(lookup: ReturnType<typeof createGuardedLookup>, opts: object) {
  return new Promise<{ err: NodeJS.ErrnoException | null; address?: unknown }>((resolve) =>
    lookup('gopaas-app.internal', opts as never, (err, address) => resolve({ err, address })),
  );
}

describe('createGuardedLookup', () => {
  const allowed = ['gopaas-app.internal'];

  it('rejette si une seule adresse résolue est interdite', async () => {
    const lookup = createGuardedLookup(allowed, fakeResolver(['172.18.0.9', '169.254.169.254']));
    const { err } = await run(lookup, { all: true });
    expect(err?.message).toBe('WEBHOOK_FORBIDDEN_ADDRESS');
  });

  it('rejette une adresse privée pour un hôte non autorisé', async () => {
    const lookup = createGuardedLookup([], fakeResolver(['93.184.216.34', '10.0.0.4']));
    const { err } = await run(lookup, { all: true });
    expect(err?.message).toBe('WEBHOOK_PRIVATE_IP');
  });

  it('accepte si toutes les adresses sont autorisées (all)', async () => {
    const lookup = createGuardedLookup(allowed, fakeResolver(['172.18.0.9', '172.18.0.10']));
    const { err, address } = await run(lookup, { all: true });
    expect(err).toBeNull();
    expect(address).toHaveLength(2);
  });

  it('renvoie une seule adresse sans all', async () => {
    const lookup = createGuardedLookup(allowed, fakeResolver(['172.18.0.9']));
    const { err, address } = await run(lookup, {});
    expect(err).toBeNull();
    expect(address).toBe('172.18.0.9');
  });
});

describe('postWebhook', () => {
  let server: Server;
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  it('ne suit pas les redirections 302 et ne touche jamais la cible', async () => {
    let targetHits = 0;
    server = createServer((req, res) => {
      if (req.url === '/target') {
        targetHits += 1;
        res.writeHead(200).end();
        return;
      }
      res.writeHead(302, { location: '/target' }).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    // Lookup d'essai non gardé : le serveur de test est en loopback.
    const passthrough = ((_h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) =>
      o?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)) as never;
    const status = await postWebhook(
      `http://localhost:${port}/hook`,
      { 'content-type': 'application/json' },
      '{}',
      passthrough,
    );
    expect(status).toBe(302);
    expect(targetHits).toBe(0);
  });

  it('abandonne sous le délai mural si le serveur goutte-à-goutte le corps', async () => {
    let interval: NodeJS.Timeout | undefined;
    server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('x');
      interval = setInterval(() => res.write('x'), 50);
      res.on('close', () => clearInterval(interval));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const passthrough = ((_h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) =>
      o?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)) as never;
    const t0 = Date.now();
    // Statut 200 connu dès les en-têtes : résolution immédiate, sans lire le corps.
    await expect(
      postWebhook(`http://localhost:${port}/hook`, {}, '{}', passthrough, 300),
    ).resolves.toBe(200);
    expect(Date.now() - t0).toBeLessThan(1000);
    clearInterval(interval);
  });

  it('rejette sous le délai mural si le serveur ne répond jamais', async () => {
    server = createServer(() => {
      /* ne répond jamais */
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const passthrough = ((_h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) =>
      o?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)) as never;
    const t0 = Date.now();
    await expect(
      postWebhook(`http://localhost:${port}/hook`, {}, '{}', passthrough, 300),
    ).rejects.toThrow('timed out');
    expect(Date.now() - t0).toBeLessThan(1500);
    server.closeAllConnections();
  });

  it('refuse localhost avec le vrai lookup gardé, sans toucher le serveur', async () => {
    let hits = 0;
    server = createServer((_req, res) => {
      hits += 1;
      res.writeHead(200).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    await expect(
      postWebhook(`http://localhost:${port}/hook`, {}, '{}', createGuardedLookup([])),
    ).rejects.toThrow('WEBHOOK_FORBIDDEN_ADDRESS');
    expect(hits).toBe(0);
  });
});
