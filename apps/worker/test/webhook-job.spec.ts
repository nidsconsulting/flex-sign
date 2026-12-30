import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkResolvedAddress, sealSecret } from '@gopaas-sign/server-runtime';
import {
  deliverWebhook,
  webhookRequest,
  type WebhookDeliveryDeps,
} from '../src/processors/webhook.processor';
import type { Resolver } from '../src/webhook-lookup';

const HOST = 'gopaas-app.internal';
const ORG = randomUUID();
const key = randomBytes(32);
const secret = `whsec_${randomBytes(24).toString('base64url')}`;

/**
 * Adresse IPv4 privée d'une interface de la machine : le serveur de test y
 * écoute, et le vrai lookup gardé l'accepte pour un hôte interne autorisé
 * (la boucle locale, elle, est toujours refusée).
 */
function lanAddress(): string | undefined {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (checkResolvedAddress(HOST, a.address, [HOST]).ok) return a.address;
    }
  }
  return undefined;
}

type Row = {
  id: string;
  organizationId: string;
  endpointId: string;
  eventId: string;
  eventType: string;
  payload: unknown;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  lastAttemptAt: Date | null;
  responseStatus: number | null;
  lastError: string | null;
  endpoint: { id: string; url: string; enabled: boolean; secretEncrypted: string | null };
};

/** Base en mémoire : mêmes appels Prisma que le processeur, sous une organisation. */
function memoryDb(rows: Row[]) {
  const seenOrgs: string[] = [];
  const withOrganization: WebhookDeliveryDeps['withOrganization'] = async (orgId, fn) => {
    seenOrgs.push(orgId);
    const visible = rows.filter((r) => r.organizationId === orgId);
    const tx = {
      webhookDelivery: {
        findFirst: async ({ where }: { where: { id: string } }) =>
          visible.find((r) => r.id === where.id) ?? null,
        update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
          const r = visible.find((x) => x.id === where.id);
          if (!r) throw new Error('not found');
          Object.assign(r, data);
          return r;
        },
      },
    };
    return fn(tx as never);
  };
  return { withOrganization, seenOrgs };
}

function row(url: string, over: Partial<Row> = {}, endpoint: Partial<Row['endpoint']> = {}): Row {
  return {
    id: randomUUID(),
    organizationId: ORG,
    endpointId: randomUUID(),
    eventId: randomUUID(),
    eventType: 'request.completed',
    payload: { id: 'evt', type: 'request.completed', data: { request_id: 'r1' } },
    status: 'pending',
    attempts: 0,
    lastAttemptAt: null,
    responseStatus: null,
    lastError: null,
    ...over,
    endpoint: {
      id: randomUUID(),
      url,
      enabled: true,
      secretEncrypted: sealSecret(secret, key),
      ...endpoint,
    },
  };
}

let ip: string | undefined;
let server: Server | undefined;
let received: Array<{ req: IncomingMessage; body: string }> = [];
let reply = 200;

async function startServer(): Promise<string> {
  received = [];
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ req, body });
      res.writeHead(reply).end();
    });
  });
  await new Promise<void>((r) => server!.listen(0, ip, r));
  const { port } = server.address() as AddressInfo;
  return `http://${HOST}:${port}/hooks/gopaas-sign`;
}

function deps(db: ReturnType<typeof memoryDb>): WebhookDeliveryDeps {
  const resolver: Resolver = (_h, _o, cb) => cb(null, [{ address: ip!, family: 4 }]);
  return {
    withOrganization: db.withOrganization,
    dataKey: () => key,
    allowedInternalHosts: [HOST],
    resolver,
    timeoutMs: 3000,
    log: () => undefined,
  };
}

beforeAll(() => {
  ip = lanAddress();
});

afterEach(async () => {
  reply = 200;
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
});

describe('deliverWebhook', () => {
  it('POST signé HMAC vers un hôte interne autorisé, via le vrai lookup gardé → delivered', async ({ skip }) => {
    if (!ip) skip();
    const url = await startServer();
    const r = row(url);
    const db = memoryDb([r]);

    const result = await deliverWebhook(
      { organizationId: ORG, deliveryId: r.id },
      { final: false },
      deps(db),
    );

    expect(result).toMatchObject({ delivered: true, status: 200 });
    expect(db.seenOrgs.every((o) => o === ORG)).toBe(true);
    expect(received).toHaveLength(1);
    const { req, body } = received[0];
    expect(req.method).toBe('POST');
    expect(req.url).toBe('/hooks/gopaas-sign');
    expect(req.headers['content-type']).toBe('application/json');
    expect(JSON.parse(body)).toEqual(r.payload);
    const ts = String(req.headers['x-gopaas-sign-timestamp']);
    expect(ts).toMatch(/^\d+$/);
    const expected = `sha256=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;
    expect(req.headers['x-gopaas-sign-signature']).toBe(expected);
    expect(req.headers['x-gopaas-sign-event-id']).toBe(r.eventId);
    expect(r).toMatchObject({ status: 'delivered', attempts: 1, responseStatus: 200, lastError: null });
    expect(r.lastAttemptAt).toBeInstanceOf(Date);
  });

  it('point d’accès sans secret chiffré → failed secret_unavailable, aucun envoi, pas de réessai', async ({ skip }) => {
    if (!ip) skip();
    const url = await startServer();
    const r = row(url, {}, { secretEncrypted: null });
    const db = memoryDb([r]);
    const logs: string[] = [];

    const result = await deliverWebhook(
      { organizationId: ORG, deliveryId: r.id },
      { final: false },
      { ...deps(db), log: (m) => logs.push(m) },
    );

    expect(result).toMatchObject({ delivered: false, skipped: 'secret_unavailable' });
    expect(received).toHaveLength(0);
    expect(r).toMatchObject({ status: 'failed', lastError: 'secret_unavailable' });
    expect(logs.join('\n')).toContain('secret_unavailable');
    expect(logs.join('\n')).not.toContain(secret);
  });

  it('réponse non 2xx : reste pending et lève (réessai BullMQ), failed à la dernière tentative', async ({ skip }) => {
    if (!ip) skip();
    const url = await startServer();
    reply = 500;
    const r = row(url);
    const db = memoryDb([r]);
    const job = { organizationId: ORG, deliveryId: r.id };

    await expect(deliverWebhook(job, { final: false }, deps(db))).rejects.toThrow('HTTP 500');
    expect(r).toMatchObject({ status: 'pending', attempts: 1, responseStatus: 500 });

    await expect(deliverWebhook(job, { final: true }, deps(db))).rejects.toThrow('HTTP 500');
    expect(r).toMatchObject({ status: 'failed', attempts: 2, responseStatus: 500, lastError: 'HTTP 500' });
  });

  it('cible refusée par la garde anti-SSRF : aucune connexion, failed à la dernière tentative', async () => {
    const r = row('http://gopaas-app.internal:9/hook');
    const db = memoryDb([r]);
    const loopback: Resolver = (_h, _o, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]);
    await expect(
      deliverWebhook(
        { organizationId: ORG, deliveryId: r.id },
        { final: true },
        { ...deps(db), resolver: loopback },
      ),
    ).rejects.toThrow('WEBHOOK_FORBIDDEN_ADDRESS');
    expect(r).toMatchObject({ status: 'failed', attempts: 1, lastError: 'WEBHOOK_FORBIDDEN_ADDRESS' });
  });

  it('livraison déjà delivered ou point d’accès désactivé : aucun envoi', async ({ skip }) => {
    if (!ip) skip();
    const url = await startServer();
    const done = row(url, { status: 'delivered', attempts: 1 });
    const off = row(url, {}, { enabled: false });
    const db = memoryDb([done, off]);

    await expect(
      deliverWebhook({ organizationId: ORG, deliveryId: done.id }, { final: false }, deps(db)),
    ).resolves.toMatchObject({ delivered: true, skipped: 'already_delivered' });
    await expect(
      deliverWebhook({ organizationId: ORG, deliveryId: off.id }, { final: false }, deps(db)),
    ).resolves.toMatchObject({ delivered: false, skipped: 'endpoint_disabled' });
    expect(received).toHaveLength(0);
    expect(off).toMatchObject({ status: 'failed', lastError: 'endpoint_disabled' });
  });

  it('livraison d’une autre organisation : introuvable sous RLS, aucun envoi', async () => {
    const r = row('http://gopaas-app.internal:9/hook', { organizationId: randomUUID() });
    const db = memoryDb([r]);
    await expect(
      deliverWebhook({ organizationId: ORG, deliveryId: r.id }, { final: false }, deps(db)),
    ).resolves.toMatchObject({ delivered: false, skipped: 'delivery_not_found' });
  });

  it('la fixture du SDK PHP est exactement la requête construite par le worker', () => {
    const fixture = JSON.parse(
      readFileSync(
        join(__dirname, '../../../integrations/gopaas-php-sdk/tests/fixtures/worker-webhook.json'),
        'utf8',
      ),
    );
    const built = webhookRequest(fixture.secret, fixture.event_id, fixture.payload, fixture.timestamp);
    expect(built.body).toBe(fixture.body);
    expect(built.headers).toEqual(fixture.headers);
  });

  it('ancien job sans deliveryId (file héritée) : acquitté sans envoi', async () => {
    const db = memoryDb([]);
    await expect(
      deliverWebhook({ organizationId: ORG } as never, { final: false }, deps(db)),
    ).resolves.toMatchObject({ delivered: false, skipped: 'legacy_job' });
  });
});
