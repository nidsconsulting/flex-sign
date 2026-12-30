/**
 * Isolation RLS PostgreSQL réelle via le rôle non-privilégié `gopaas_sign_app`.
 * Le superuser `gopaas_sign` BYPASS RLS — les tests SET ROLE app.
 *
 * Prérequis : policies FORCE RLS + rôle gopaas_sign_app (prisma/sql/rls.sql)
 *             + fonctions SECURITY DEFINER (prisma/sql/auth-lookups.sql)
 * Env : DATABASE_URL (rôle propriétaire) + RUN_SECURITY_DB_TESTS=1
 */
import { afterAll, describe, expect, it } from "vitest";
import { PrismaClient, Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";

const run =
  Boolean(process.env.DATABASE_URL) &&
  (process.env.RUN_SECURITY_DB_TESTS === "1" || process.env.CI === "true");

describe.skipIf(!run)("RLS PostgreSQL — isolation tenant", () => {
  const prisma = new PrismaClient();

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function asAppRole<T>(
    organizationId: string,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE gopaas_sign_app`;
      await tx.$executeRaw`SELECT set_config('app.current_organization_id', ${organizationId}, true)`;
      return fn(tx);
    });
  }

  it("org A ne voit pas les documents org B (rôle app + FORCE RLS)", async () => {
    const orgA = randomUUID();
    const orgB = randomUUID();

    // Create orgs as table owner (bootstrap), then verify via app role
    await prisma.organization.createMany({
      data: [
        { id: orgA, name: `RLS-A-${Date.now()}`, defaultLocale: "fr" },
        { id: orgB, name: `RLS-B-${Date.now()}`, defaultLocale: "fr" },
      ],
    });

    const docB = await asAppRole(orgB, (tx) =>
      tx.document.create({
        data: {
          organizationId: orgB,
          objectKey: `org/${orgB}/documents/rls-test.pdf`,
          sha256: "b".repeat(64),
          mime: "application/pdf",
          sizeBytes: 12n,
          originalFilename: "b.pdf",
          status: "validated",
        },
      }),
    );

    const leaked = await asAppRole(orgA, (tx) =>
      tx.document.findMany({ where: { id: docB.id } }),
    );
    expect(leaked).toEqual([]);

    const visible = await asAppRole(orgB, (tx) =>
      tx.document.findMany({ where: { id: docB.id } }),
    );
    expect(visible).toHaveLength(1);

    await asAppRole(orgB, (tx) => tx.document.delete({ where: { id: docB.id } }));
    await prisma.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } });
  });

  it("GUC vide → 0 ligne pour le rôle app", async () => {
    const orgId = randomUUID();
    await prisma.organization.create({
      data: { id: orgId, name: `RLS-empty-${Date.now()}`, defaultLocale: "fr" },
    });

    const doc = await asAppRole(orgId, (tx) =>
      tx.document.create({
        data: {
          organizationId: orgId,
          objectKey: `org/${orgId}/documents/empty-guc.pdf`,
          sha256: "c".repeat(64),
          mime: "application/pdf",
          sizeBytes: 8n,
          originalFilename: "c.pdf",
          status: "validated",
        },
      }),
    );

    const rows = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE gopaas_sign_app`;
      await tx.$executeRaw`SELECT set_config('app.current_organization_id', '', true)`;
      // Policies en NULLIF(..., '')::uuid : GUC vide → 0 ligne, pas d'erreur 22P02.
      return tx.document.findMany({ where: { id: doc.id } });
    });
    expect(rows).toEqual([]);

    await asAppRole(orgId, (tx) => tx.document.delete({ where: { id: doc.id } }));
    await prisma.organization.delete({ where: { id: orgId } });
  });

  it("fonctions auth_* (SECURITY DEFINER) : lecture avant authentification sous le rôle app, sans contexte", async () => {
    const orgA = randomUUID();
    const orgB = randomUUID();
    const stamp = Date.now();
    await prisma.organization.createMany({
      data: [
        { id: orgA, name: `RLS-auth-A-${stamp}`, defaultLocale: "fr" },
        { id: orgB, name: `RLS-auth-B-${stamp}`, defaultLocale: "fr" },
      ],
    });
    const user = await prisma.user.create({
      data: { email: `rls-auth-${stamp}@rls.test` },
    });
    await prisma.membership.create({
      data: { organizationId: orgA, userId: user.id, role: "owner" },
    });
    await prisma.membership.create({
      data: { organizationId: orgB, userId: user.id, role: "member" },
    });
    const prefix = `gsk_${stamp.toString(16).slice(-8)}`;
    await prisma.apiCredential.createMany({
      data: [
        { organizationId: orgA, name: "active", keyPrefix: prefix, keyHash: "h1", scopes: ["*"] },
        {
          organizationId: orgB,
          name: "revoked",
          keyPrefix: prefix,
          keyHash: "h2",
          scopes: ["*"],
          revokedAt: new Date(),
        },
      ],
    });

    try {
      const result = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE gopaas_sign_app`;
        const memberships = await tx.$queryRaw<Array<{ organization_id: string; role: string }>>`
          SELECT organization_id, role FROM auth_memberships_for_user(${user.id}::uuid)`;
        const creds = await tx.$queryRaw<Array<{ organization_id: string }>>`
          SELECT organization_id FROM auth_api_credential_candidates(${prefix})`;
        return { memberships, creds };
      });
      // Sans contexte, la table reste invisible : 0 ligne, sans erreur.
      const direct = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE gopaas_sign_app`;
        const rows = await tx.$queryRaw<Array<{ n: bigint }>>`
          SELECT count(*) AS n FROM membership WHERE user_id = ${user.id}::uuid`;
        return Number(rows[0]!.n);
      });
      expect(direct).toBe(0);
      // …mais la fonction renvoie les memberships de l'utilisateur, toutes organisations.
      expect(result.memberships.map((m) => m.organization_id).sort()).toEqual(
        [orgA, orgB].sort(),
      );
      expect(result.memberships.find((m) => m.organization_id === orgA)?.role).toBe("owner");
      // Clés révoquées exclues.
      expect(result.creds).toEqual([{ organization_id: orgA }]);
    } finally {
      await prisma.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  });

  it("connexion réutilisée après un contexte : sans contexte → 0 ligne (pas de 22P02)", async () => {
    // Une seule connexion : la transaction suivante réutilise forcément celle
    // où la GUC a été positionnée (elle y subsiste avec la valeur '').
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.set("connection_limit", "1");
    const single = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    const orgId = randomUUID();
    await prisma.organization.create({
      data: { id: orgId, name: `RLS-reuse-${Date.now()}`, defaultLocale: "fr" },
    });
    try {
      const withContext = await single.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE gopaas_sign_app`;
        await tx.$executeRaw`SELECT set_config('app.current_organization_id', ${orgId}, true)`;
        return tx.organization.count({ where: { id: orgId } });
      });
      expect(withContext).toBe(1);

      const after = await single.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE gopaas_sign_app`;
        const [guc] = await tx.$queryRaw<Array<{ v: string | null }>>`
          SELECT current_setting('app.current_organization_id', true) AS v`;
        const orgs = await tx.organization.count({ where: { id: orgId } });
        const docs = await tx.document.count();
        return { guc: guc!.v, orgs, docs };
      });
      // La GUC subsiste vide sur la connexion réutilisée…
      expect(after.guc).toBe("");
      // …et la lecture sans contexte renvoie 0 ligne, sans lever d'erreur.
      expect(after.orgs).toBe(0);
      expect(after.docs).toBe(0);
    } finally {
      await single.$disconnect();
      await prisma.organization.delete({ where: { id: orgId } });
    }
  });
});
