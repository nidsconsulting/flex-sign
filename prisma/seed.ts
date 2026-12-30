/**
 * Minimal Prisma seed stub.
 * Expand once apps/api and auth flows exist.
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const existing = await prisma.organization.findFirst({
    where: { name: "Demo Org" },
  });

  if (existing) {
    console.log("Seed skipped: Demo Org already exists", existing.id);
    return;
  }

  const org = await prisma.organization.create({
    data: {
      name: "Demo Org",
      defaultLocale: "fr",
      status: "active",
      settings: { otpRequired: false, retentionMonths: 24 },
    },
  });

  console.log("Seeded organization:", org.id);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
