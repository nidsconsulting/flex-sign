import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { config } from 'dotenv';
import * as argon2 from 'argon2';
import { PrismaService } from '../prisma/prisma.service';

const USAGE = `Usage:
  api-key create --org <nom|id> --name <libellé> [--expires-days <n>]
  api-key list   --org <nom|id>
  api-key revoke --id <uuid>`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CliIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

class UsageError extends Error {}

type Command =
  | { cmd: 'create'; org: string; name: string; expiresDays?: number }
  | { cmd: 'list'; org: string }
  | { cmd: 'revoke'; id: string };

function parse(argv: string[]): Command {
  const [cmd, ...rest] = argv;
  let values: { org?: string; name?: string; 'expires-days'?: string; id?: string };
  try {
    ({ values } = parseArgs({
      args: rest,
      options: {
        org: { type: 'string' },
        name: { type: 'string' },
        'expires-days': { type: 'string' },
        id: { type: 'string' },
      },
    }));
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const org = values.org?.trim();
  if (cmd === 'create') {
    const name = values.name?.trim();
    if (!org || !name) throw new UsageError('--org et --name sont obligatoires.');
    let expiresDays: number | undefined;
    if (values['expires-days'] !== undefined) {
      const raw = values['expires-days'].trim();
      if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 3650) {
        throw new UsageError('--expires-days doit être un entier entre 1 et 3650.');
      }
      expiresDays = Number(raw);
    }
    return { cmd, org, name, expiresDays };
  }
  if (cmd === 'list') {
    if (!org) throw new UsageError('--org est obligatoire.');
    return { cmd, org };
  }
  if (cmd === 'revoke') {
    const id = values.id?.trim();
    if (!id || !UUID_RE.test(id)) throw new UsageError('--id doit être un UUID.');
    return { cmd, id };
  }
  throw new UsageError('Commande inconnue ou absente.');
}

/** Organisation désignée par son identifiant ou son nom exact (pas de slug en base). */
async function findOrg(prisma: PrismaService, ref: string): Promise<{ id: string; name: string }> {
  const matches = await prisma.organization.findMany({
    where: UUID_RE.test(ref) ? { id: ref } : { name: ref },
    select: { id: true, name: true },
    take: 2,
  });
  if (matches.length === 0) throw new Error(`Organisation introuvable : « ${ref} ».`);
  if (matches.length > 1) {
    throw new Error(`Plusieurs organisations nommées « ${ref} » : utiliser son identifiant.`);
  }
  return matches[0];
}

const iso = (d: Date | null) => (d ? d.toISOString() : '-');

/**
 * Exécute une commande ; renvoie le code de sortie. Le hash n'est jamais
 * affiché ; la clé en clair l'est une seule fois, à la création.
 */
export async function runApiKeyCli(
  prisma: PrismaService,
  argv: string[],
  io: CliIo,
): Promise<number> {
  try {
    const c = parse(argv);

    if (c.cmd === 'create') {
      const org = await findOrg(prisma, c.org);
      // Même format que ApiKeyAuthGuard : préfixe = 12 premiers caractères.
      const secret = `gsk_${randomBytes(32).toString('base64url')}`;
      const keyHash = await argon2.hash(secret, { type: argon2.argon2id });
      const expiresAt = c.expiresDays
        ? new Date(Date.now() + c.expiresDays * 86_400_000)
        : null;
      const row = await prisma.apiCredential.create({
        data: {
          organizationId: org.id,
          name: c.name,
          keyPrefix: secret.slice(0, 12),
          keyHash,
          scopes: [],
          expiresAt,
        },
        select: { id: true },
      });
      io.out(`Clé API créée pour « ${org.name} » (${org.id}).`);
      io.out(`  id      : ${row.id}`);
      io.out(`  expire  : ${iso(expiresAt)}`);
      io.out(`  clé     : ${secret}`);
      io.out("Cette clé n'est affichée qu'une seule fois : transmettez-la maintenant.");
      return 0;
    }

    if (c.cmd === 'list') {
      const org = await findOrg(prisma, c.org);
      const rows = await prisma.apiCredential.findMany({
        where: { organizationId: org.id },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          name: true,
          keyPrefix: true,
          createdAt: true,
          expiresAt: true,
          revokedAt: true,
        },
      });
      io.out(`Clés API de « ${org.name} » (${org.id}) : ${rows.length}`);
      for (const r of rows) {
        io.out(
          [
            r.id,
            r.name,
            `préfixe=${r.keyPrefix}`,
            `créée=${iso(r.createdAt)}`,
            `expire=${iso(r.expiresAt)}`,
            `révoquée=${iso(r.revokedAt)}`,
          ].join('  '),
        );
      }
      return 0;
    }

    const existing = await prisma.apiCredential.findUnique({
      where: { id: c.id },
      select: { id: true, revokedAt: true },
    });
    if (!existing) throw new Error(`Clé API introuvable : ${c.id}.`);
    if (existing.revokedAt) {
      io.out(`Déjà révoquée le ${iso(existing.revokedAt)} : aucune écriture.`);
      return 0;
    }
    const revokedAt = new Date();
    await prisma.apiCredential.update({ where: { id: c.id }, data: { revokedAt } });
    io.out(`Clé ${c.id} révoquée le ${iso(revokedAt)}.`);
    return 0;
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`${e.message}\n${USAGE}`);
    } else {
      io.err(e instanceof Error ? e.message : String(e));
    }
    return 1;
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const io: CliIo = { out: console.log, err: console.error };
  // Valide les arguments avant toute connexion (usage immédiat, sans base).
  try {
    parse(argv);
  } catch (e) {
    io.err(`${(e as Error).message}\n${USAGE}`);
    process.exit(1);
  }
  // Même résolution .env et rôle propriétaire que bootstrap-org.
  config({ path: join(__dirname, '../../../../.env') });
  config({ path: join(__dirname, '../../.env') });
  if (process.env.DATABASE_URL_OWNER) {
    process.env.DATABASE_URL = process.env.DATABASE_URL_OWNER;
  }
  const prisma = new PrismaService();
  await prisma.$connect();
  let code = 1;
  try {
    code = await runApiKeyCli(prisma, argv, io);
  } finally {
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
