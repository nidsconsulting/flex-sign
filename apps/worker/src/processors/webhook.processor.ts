import { Job } from 'bullmq';
import { Prisma } from '@prisma/client';
import { createHmac } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import {
  checkResolvedAddress,
  checkWebhookUrl,
  loadDataKey,
  openSecret,
  parseAllowedInternalHosts,
} from '@gopaas-sign/server-runtime';
import { withOrganization } from '../db';
import { createGuardedLookup, type Resolver } from '../webhook-lookup';

const allowedInternalHosts = parseAllowedInternalHosts(
  process.env.WEBHOOK_ALLOWED_INTERNAL_HOSTS,
);

export function signWebhook(
  secret: string,
  timestamp: number,
  rawBody: string,
): string {
  return `sha256=${createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex')}`;
}

/**
 * Requête HTTP d'un webhook : corps JSON et en-têtes `X-Gopaas-Sign-*`
 * (signature HMAC-SHA256 de `{timestamp}.{corps brut}`). Format vérifié par le
 * SDK PHP (integrations/gopaas-php-sdk/tests/fixtures/worker-webhook.json).
 */
export function webhookRequest(
  secret: string,
  eventId: string,
  payload: unknown,
  timestamp: number,
): { body: string; headers: Record<string, string> } {
  const body = JSON.stringify(payload ?? {});
  return {
    body,
    headers: {
      'content-type': 'application/json',
      'X-Gopaas-Sign-Signature': signWebhook(secret, timestamp, body),
      'X-Gopaas-Sign-Timestamp': String(timestamp),
      'X-Gopaas-Sign-Event-Id': eventId,
    },
  };
}

/**
 * POST sans suivi de redirection ; la résolution DNS passe par `lookup`
 * (gardé), la connexion utilise l'adresse vérifiée. TLS/SNI restent sur
 * l'hôte d'origine.
 */
export function postWebhook(
  url: string,
  headers: Record<string, string>,
  body: string,
  lookup: ReturnType<typeof createGuardedLookup>,
  timeoutMs = 10_000,
): Promise<number> {
  const target = new URL(url);
  const send = target.protocol === 'http:' ? httpRequest : httpsRequest;
  return new Promise<number>((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    const settle = (fn: () => void) => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      fn();
    };
    const req = send(
      target,
      {
        method: 'POST',
        headers: { ...headers, 'content-length': Buffer.byteLength(body) },
        lookup: lookup as never,
      },
      (res) => {
        // Le statut suffit : on ne lit pas le corps (potentiellement sans fin).
        const status = res.statusCode ?? 0;
        settle(() => resolve(status));
        res.destroy();
      },
    );
    // Délai mural total (et non simple inactivité de socket).
    timer = setTimeout(
      () => req.destroy(new Error('Webhook delivery timed out')),
      timeoutMs,
    );
    req.on('error', (err) => settle(() => reject(err)));
    req.end(body);
  });
}

/** Contrôles statiques avant connexion (les IP littérales ne passent pas par lookup). */
function assertDeliverableUrl(url: string, allowed: string[]): void {
  const verdict = checkWebhookUrl(url, allowed);
  if (!verdict.ok) throw new Error(verdict.code);
  const bare = new URL(url).hostname.replace(/^\[|\]$/g, '');
  if (isIP(bare)) {
    const literal = checkResolvedAddress(bare, bare, allowed);
    if (!literal.ok) throw new Error(literal.code);
  }
}

export interface WebhookJobData {
  organizationId: string;
  deliveryId: string;
}

export interface WebhookDeliveryDeps {
  withOrganization: <T>(
    organizationId: string,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ) => Promise<T>;
  dataKey: () => Buffer;
  allowedInternalHosts: string[];
  /** Résolveur DNS sous la garde anti-SSRF (tests) ; défaut : DNS système. */
  resolver?: Resolver;
  timeoutMs?: number;
  log?: (message: string) => void;
}

export type WebhookDeliveryResult = {
  delivered: boolean;
  status?: number;
  skipped?: string;
};

const defaultDeps: WebhookDeliveryDeps = {
  withOrganization,
  dataKey: () => loadDataKey(process.env),
  allowedInternalHosts,
  // eslint-disable-next-line no-console
  log: (message) => console.log(message),
};

/**
 * Livre une ligne `webhook_delivery` : relit livraison et point d'accès sous
 * RLS, déchiffre le secret, signe, envoie sous la garde anti-SSRF et
 * enregistre le résultat. Lève sur échec réseau ou non-2xx pour que BullMQ
 * réessaie ; `failed` à la dernière tentative.
 */
export async function deliverWebhook(
  data: WebhookJobData,
  attempt: { final: boolean },
  deps: WebhookDeliveryDeps,
): Promise<WebhookDeliveryResult> {
  const log = deps.log ?? (() => undefined);
  if (!data?.organizationId || !data?.deliveryId) {
    // Job mis en file avant la livraison réelle (sans ligne en base).
    log('[webhook] legacy job without deliveryId acknowledged');
    return { delivered: false, skipped: 'legacy_job' };
  }
  const { organizationId, deliveryId } = data;

  const delivery = await deps.withOrganization(organizationId, (tx) =>
    tx.webhookDelivery.findFirst({
      where: { id: deliveryId, organizationId },
      include: { endpoint: true },
    }),
  );
  if (!delivery) {
    log(`[webhook] delivery=${deliveryId} not found`);
    return { delivered: false, skipped: 'delivery_not_found' };
  }
  if (delivery.status === 'delivered') {
    return { delivered: true, skipped: 'already_delivered' };
  }

  const tag = `[webhook] delivery=${deliveryId} event=${delivery.eventType} endpoint=${delivery.endpointId}`;
  const save = (update: Prisma.WebhookDeliveryUpdateInput) =>
    deps.withOrganization(organizationId, (tx) =>
      tx.webhookDelivery.update({ where: { id: deliveryId }, data: update }),
    );
  const giveUp = async (reason: string): Promise<WebhookDeliveryResult> => {
    await save({ status: 'failed', lastError: reason });
    log(`${tag} failed reason=${reason}`);
    return { delivered: false, skipped: reason };
  };

  const endpoint = delivery.endpoint;
  if (!endpoint.enabled) return giveUp('endpoint_disabled');
  // Point d'accès enregistré avant le chiffrement des secrets : à réenregistrer.
  if (!endpoint.secretEncrypted) return giveUp('secret_unavailable');
  let secret: string;
  try {
    secret = openSecret(endpoint.secretEncrypted, deps.dataKey());
  } catch {
    return giveUp('secret_undecryptable');
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const { body, headers } = webhookRequest(secret, delivery.eventId, delivery.payload, timestamp);
  let status: number | undefined;
  let error: string | undefined;
  try {
    assertDeliverableUrl(endpoint.url, deps.allowedInternalHosts);
    status = await postWebhook(
      endpoint.url,
      headers,
      body,
      createGuardedLookup(deps.allowedInternalHosts, deps.resolver),
      deps.timeoutMs,
    );
    // Pas de suivi de redirection : tout statut hors 2xx (3xx inclus) est un échec.
    if (status < 200 || status > 299) error = `HTTP ${status}`;
  } catch (err) {
    error = ((err as Error).message || 'delivery_error').slice(0, 500);
  }

  const attempts = delivery.attempts + 1;
  const lastAttemptAt = new Date();
  if (!error) {
    await save({ status: 'delivered', attempts, lastAttemptAt, responseStatus: status, lastError: null });
    log(`${tag} delivered status=${status} attempts=${attempts}`);
    return { delivered: true, status };
  }
  await save({
    status: attempt.final ? 'failed' : 'pending',
    attempts,
    lastAttemptAt,
    responseStatus: status ?? null,
    lastError: error,
  });
  log(`${tag} attempt=${attempts} error=${error}${attempt.final ? ' final' : ''}`);
  throw new Error(error.startsWith('HTTP ') ? `Webhook delivery failed: ${error}` : error);
}

export function processWebhookJob(
  job: Job<WebhookJobData>,
): Promise<WebhookDeliveryResult> {
  const final = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
  return deliverWebhook(job.data, { final }, defaultDeps);
}
