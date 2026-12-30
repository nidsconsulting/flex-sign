import { Prisma, PrismaClient } from '@prisma/client';

/**
 * Client Prisma unique du worker. En exécution, DATABASE_URL désigne le rôle
 * `gopaas_sign_app` (non superutilisateur, soumis à FORCE RLS) : toute lecture
 * ou écriture d'une table tenant doit passer par `withOrganization`.
 */
export const prisma: PrismaClient = new PrismaClient();

/**
 * Exécute `fn` dans une transaction interactive après avoir positionné
 * `app.current_organization_id` (portée transaction) pour les policies RLS.
 * Même mécanique que `PrismaService.withOrganization` côté API.
 */
export async function withOrganization<T>(
  organizationId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_organization_id', ${organizationId}, true)`;
    return fn(tx);
  });
}
