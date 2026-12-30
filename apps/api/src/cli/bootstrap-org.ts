import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { config } from 'dotenv';
import { join } from 'node:path';
import { IdentityService } from '../identity/identity.service';
import { PrismaService } from '../prisma/prisma.service';

export interface BootstrapArgs {
  name: string;
  adminEmail: string;
  locale?: string;
}

export type BootstrapResult =
  | {
      status: 'created' | 'reissued';
      organizationId: string;
      userId: string;
      email: string;
      activationLink: string;
    }
  | { status: 'exists'; organizationId: string; userId: string; email: string };

export interface BootstrapDeps {
  findOwner(
    name: string,
    email: string,
  ): Promise<{
    organizationId: string;
    userId: string;
    email: string;
    /** Le propriétaire a déjà défini son mot de passe. */
    activated: boolean;
  } | null>;
  emailTaken(email: string): Promise<boolean>;
  provision: IdentityService['provisionOrganization'];
  /** Émet un lien d'activation (valable 7 jours) et invalide les précédents. */
  issueActivationLink(userId: string): Promise<string>;
}

export function parseBootstrapArgs(argv: string[]): BootstrapArgs {
  const { values } = parseArgs({
    args: argv,
    options: {
      name: { type: 'string' },
      'admin-email': { type: 'string' },
      locale: { type: 'string' },
    },
  });
  const name = values.name?.trim();
  const adminEmail = values['admin-email']?.trim().toLowerCase();
  if (!name || !adminEmail || !adminEmail.includes('@')) {
    throw new Error(
      'Usage: bootstrap-org --name "<organisation>" --admin-email <email> [--locale fr]',
    );
  }
  return { name, adminEmail, locale: values.locale ?? 'fr' };
}

/**
 * Crée l'organisation et son premier propriétaire (sans mot de passe) et
 * émet un lien d'activation. Idempotent : un propriétaire déjà activé n'est
 * pas touché ; un propriétaire non activé reçoit un nouveau lien.
 */
export async function bootstrapOrg(
  deps: BootstrapDeps,
  args: BootstrapArgs,
): Promise<BootstrapResult> {
  const existing = await deps.findOwner(args.name, args.adminEmail);
  if (existing) {
    const { activated, ...ids } = existing;
    if (activated) return { status: 'exists', ...ids };
    return {
      status: 'reissued',
      ...ids,
      activationLink: await deps.issueActivationLink(existing.userId),
    };
  }

  if (await deps.emailTaken(args.adminEmail)) {
    throw new Error(
      `L'email ${args.adminEmail} existe déjà sans être propriétaire de « ${args.name} » ; aucune écriture effectuée.`,
    );
  }

  const created = await deps.provision({
    email: args.adminEmail,
    preferredLocale: args.locale,
    organizationName: args.name,
  });
  return {
    status: 'created',
    organizationId: created.organizationId,
    userId: created.userId,
    email: created.email,
    activationLink: await deps.issueActivationLink(created.userId),
  };
}

/**
 * Point unique de remise du lien d'activation : seul endroit où un jeton brut
 * est affiché, une seule fois.
 */
export function reportResult(
  result: BootstrapResult,
  log: (line: string) => void = console.log,
): void {
  if (result.status === 'exists') {
    log('Déjà présent et activé : aucune écriture.');
    log(`  organisation : ${result.organizationId}`);
    log(`  utilisateur  : ${result.userId} (${result.email})`);
    return;
  }
  log(
    result.status === 'created'
      ? 'Organisation et propriétaire créés.'
      : 'Propriétaire pas encore activé : nouveau lien émis (les précédents sont invalidés).',
  );
  log(`  organisation : ${result.organizationId}`);
  log(`  utilisateur  : ${result.userId} (${result.email})`);
  log(`  lien d'activation : ${result.activationLink}`);
  log("Ce lien est valable 7 jours et n'est affiché qu'une seule fois : transmettez-le maintenant.");
}

async function main(): Promise<void> {
  const args = parseBootstrapArgs(process.argv.slice(2));
  // Même résolution .env que AppModule ; DATABASE_URL du rôle propriétaire.
  config({ path: join(__dirname, '../../../../.env') });
  config({ path: join(__dirname, '../../.env') });
  // Quand DATABASE_URL désigne le rôle runtime (gopaas_sign_app, sous RLS),
  // DATABASE_URL_OWNER fournit le rôle propriétaire attendu par ce CLI.
  if (process.env.DATABASE_URL_OWNER) {
    process.env.DATABASE_URL = process.env.DATABASE_URL_OWNER;
  }
  // Construction manuelle : tsx n'émet pas les métadonnées de décorateurs,
  // et ce CLI n'a besoin ni de Redis ni de S3.
  const prisma = new PrismaService();
  await prisma.$connect();
  try {
    const identity = new IdentityService(prisma);
    const result = await bootstrapOrg(
      {
        async findOwner(name, email) {
          const m = await prisma.membership.findFirst({
            where: {
              role: 'owner',
              archivedAt: null,
              organization: { name },
              user: { email },
            },
            select: {
              organizationId: true,
              userId: true,
              user: { select: { passwordHash: true } },
            },
          });
          return m
            ? {
                organizationId: m.organizationId,
                userId: m.userId,
                email,
                activated: m.user.passwordHash !== null,
              }
            : null;
        },
        async emailTaken(email) {
          return (await prisma.user.count({ where: { email } })) > 0;
        },
        provision: (input) => identity.provisionOrganization(input),
        issueActivationLink: (userId) => identity.issueActivationLink(userId),
      },
      args,
    );
    reportResult(result);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
