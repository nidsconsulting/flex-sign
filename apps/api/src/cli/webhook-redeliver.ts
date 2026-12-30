import 'reflect-metadata';
import { join } from 'node:path';
import { config } from 'dotenv';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';

const USAGE = `Usage:
  webhook-redeliver --pending                toutes les livraisons « pending »
  webhook-redeliver --request <id demande>   livraisons « pending » / « failed » d'une demande
  webhook-redeliver --delivery <id>          une livraison « pending » / « failed »

Remet en file les livraisons webhook (après une indisponibilité de Redis, une
purge, ou un récepteur revenu après l'épuisement des réessais). Une livraison
« failed » repasse « pending » ; une livraison « delivered » n'est jamais
renvoyée ; un job encore en attente n'est pas doublé.`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

export interface RedeliverDeps {
  /** Rôle propriétaire : toutes organisations, hors RLS. */
  prisma: PrismaService;
  requeue(organizationId: string, deliveryId: string): Promise<'queued' | 'already_queued'>;
}

type Target =
  | { kind: 'pending' }
  | { kind: 'request'; id: string }
  | { kind: 'delivery'; id: string };

function parse(argv: string[]): Target | null {
  if (argv.length === 1 && argv[0] === '--pending') return { kind: 'pending' };
  if (argv.length === 2 && UUID_RE.test(argv[1] ?? '')) {
    if (argv[0] === '--request') return { kind: 'request', id: argv[1]! };
    if (argv[0] === '--delivery') return { kind: 'delivery', id: argv[1]! };
  }
  return null;
}

export async function runWebhookRedeliverCli(
  deps: RedeliverDeps,
  argv: string[],
  io: CliIo,
): Promise<number> {
  const target = parse(argv);
  if (!target) {
    io.err(USAGE);
    return 1;
  }
  try {
    const select = { id: true, organizationId: true, status: true, eventType: true } as const;
    let rows: Array<{ id: string; organizationId: string; status: string; eventType: string }>;
    if (target.kind === 'pending') {
      rows = await deps.prisma.webhookDelivery.findMany({
        where: { status: 'pending' },
        select,
        orderBy: { createdAt: 'asc' },
      });
    } else if (target.kind === 'request') {
      rows = await deps.prisma.webhookDelivery.findMany({
        where: {
          status: { in: ['pending', 'failed'] },
          payload: { path: ['data', 'request_id'], equals: target.id },
        },
        select,
        orderBy: { createdAt: 'asc' },
      });
    } else {
      const one = await deps.prisma.webhookDelivery.findUnique({
        where: { id: target.id },
        select,
      });
      if (!one) throw new Error(`Livraison introuvable : ${target.id}.`);
      if (one.status === 'delivered') {
        io.out(`Livraison ${one.id} (${one.eventType}) déjà livrée : rien à faire.`);
        return 0;
      }
      rows = [one];
    }

    let queued = 0;
    let already = 0;
    for (const row of rows) {
      if (row.status === 'failed') {
        await deps.prisma.webhookDelivery.update({
          where: { id: row.id },
          data: { status: 'pending' },
        });
      }
      const r = await deps.requeue(row.organizationId, row.id);
      if (r === 'queued') queued += 1;
      else already += 1;
      io.out(`${row.id}  ${row.eventType}  ${row.status} -> ${r === 'queued' ? 'remise en file' : 'déjà en file'}`);
    }
    io.out(`${rows.length} livraison(s) : ${queued} remise(s) en file, ${already} déjà en file.`);
    return 0;
  } catch (e) {
    const body = (e as { response?: { code?: string; message?: string } }).response;
    io.err(body?.code ? `${body.code} : ${body.message ?? ''}` : (e as Error).message);
    return 1;
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const io: CliIo = { out: console.log, err: console.error };
  if (!parse(argv)) {
    io.err(USAGE);
    process.exit(1);
  }
  // Même résolution .env et rôle propriétaire que api-key / bootstrap-org.
  config({ path: join(__dirname, '../../../../.env') });
  config({ path: join(__dirname, '../../.env') });
  if (process.env.DATABASE_URL_OWNER) {
    process.env.DATABASE_URL = process.env.DATABASE_URL_OWNER;
  }
  const prisma = new PrismaService();
  await prisma.$connect();
  const queues = new QueueService();
  let code = 1;
  try {
    code = await runWebhookRedeliverCli(
      {
        prisma,
        requeue: (organizationId, deliveryId) =>
          queues.requeue('webhook', 'deliver', { organizationId, deliveryId }, `delivery_${deliveryId}`),
      },
      argv,
      io,
    );
  } finally {
    await queues.onModuleDestroy();
    await prisma.$disconnect();
  }
  process.exit(code);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
