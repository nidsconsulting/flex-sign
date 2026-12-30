import 'reflect-metadata';
import { join } from 'node:path';
import { config } from 'dotenv';
import { PrismaService } from '../prisma/prisma.service';
import { S3StorageService } from '../storage/s3-storage.service';
import { EvidenceService } from '../evidence/evidence.service';
import { VisualPdfSigningProvider } from '../pdf-signing/visual-pdf-signing.provider';
import { FinalizationService } from '../pdf-signing/finalization.service';
import { WebhookEventsService } from '../webhooks/webhook-events.service';
import { QueueService } from '../queue/queue.service';

const USAGE = `Usage:
  finalize-request <id de la demande>

Rejoue la finalisation d'une demande restée « finalizing » (PDF signé,
passage à « completed », webhook request.completed, scellement de la preuve),
ou scelle la preuve manquante d'une demande « completed ». Idempotent.
Refuse (code 1, REQUEST_NOT_FULLY_SIGNED) une demande dont un destinataire
n'a pas signé.`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

export interface FinalizeDeps {
  /** Rôle propriétaire : lecture de la demande hors contexte d'organisation. */
  prisma: PrismaService;
  finalize: FinalizationService['finalize'];
}

export async function runFinalizeRequestCli(
  deps: FinalizeDeps,
  argv: string[],
  io: CliIo,
): Promise<number> {
  const id = argv[0]?.trim();
  if (!id || argv.length !== 1 || !UUID_RE.test(id)) {
    io.err(USAGE);
    return 1;
  }
  try {
    const req = await deps.prisma.signatureRequest.findUnique({
      where: { id },
      select: { organizationId: true, status: true },
    });
    if (!req) throw new Error(`Demande introuvable : ${id}.`);
    io.out(`Demande ${id} (organisation ${req.organizationId}) : statut ${req.status}.`);
    const result = await deps.finalize(req.organizationId, id);
    const after = await deps.prisma.signatureRequest.findUniqueOrThrow({
      where: { id },
      select: { status: true },
    });
    io.out(
      [
        `Statut : ${after.status}`,
        `preuve : ${String(result.evidence_package_id ?? '-')}`,
        result.already_completed
          ? '(déjà finalisée : aucune nouvelle écriture du PDF)'
          : `final_sha256 : ${'final_sha256' in result ? String(result.final_sha256 ?? '-') : '-'}`,
      ].join('  '),
    );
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
  if (argv.length !== 1 || !UUID_RE.test(argv[0] ?? '')) {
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
  const storage = new S3StorageService();
  const queues = new QueueService();
  const webhookEvents = new WebhookEventsService(prisma, queues);
  const finalization = new FinalizationService(
    prisma,
    storage,
    new VisualPdfSigningProvider(),
    new EvidenceService(prisma, storage),
    webhookEvents,
  );
  let code = 1;
  try {
    code = await runFinalizeRequestCli(
      { prisma, finalize: finalization.finalize.bind(finalization) },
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
