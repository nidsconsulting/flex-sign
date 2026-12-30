import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { config } from 'dotenv';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { S3StorageService } from '../src/storage/s3-storage.service';
import { EvidenceService } from '../src/evidence/evidence.service';

/**
 * I4 : la preuve n'est scellée qu'une fois, pour une demande terminée ;
 * `completed_at` vient de l'événement de fin, `auth_method` de la politique
 * OTP ; le manifeste scellé contient bien les destinataires (consentement).
 */

const RUN = `seal${Date.now()}`;
const prisma = new PrismaService(ownerDb());
const RUNTIME_URL =
  'postgresql://gopaas_sign_app:gopaas_sign_app_dev@localhost:5432/gopaas_sign?schema=public';
const runtime = new PrismaService({ datasources: { db: { url: RUNTIME_URL } } });

const objects = new Map<string, Buffer>();
let puts = 0;
const storage = {
  buildEvidenceKey: (org: string, req: string, name: string) =>
    `org/${org}/evidence/${req}/${name}`,
  putObject: async (key: string, body: Buffer) => {
    puts += 1;
    objects.set(key, Buffer.from(body));
  },
  getObjectBuffer: async (key: string) => {
    const b = objects.get(key);
    if (!b) throw new Error(`no object ${key}`);
    return b;
  },
} as unknown as S3StorageService;
const evidence = new EvidenceService(runtime, storage);

const orgIds: string[] = [];
let userId: string;
const COMPLETED_AT = new Date('2026-12-08T10:11:12.000Z');

async function seed(opts: { otp: boolean; status: 'completed' | 'draft' }) {
  const org = await prisma.organization.create({
    data: {
      name: `Org ${RUN} ${orgIds.length}`,
      settings: opts.otp ? {} : { otp_required: false },
    },
  });
  orgIds.push(org.id);
  const req = await prisma.signatureRequest.create({
    data: { organizationId: org.id, createdBy: userId, status: opts.status, ordering: 'parallel' },
  });
  await prisma.recipient.create({
    data: {
      organizationId: org.id,
      signatureRequestId: req.id,
      name: 'Alice',
      email: `${RUN}-${orgIds.length}@seal.test`,
      orderIndex: 1,
      status: opts.status === 'completed' ? 'completed' : 'pending',
      consentText: 'Je consens.',
      consentVersion: '2026-01',
      consentedAt: new Date('2026-12-08T10:11:00.000Z'),
    },
  });
  let prev = '0'.repeat(64);
  const events =
    opts.status === 'completed'
      ? [
          { type: 'status.sent', at: new Date('2026-12-08T10:00:00.000Z') },
          {
            type: 'pdf.finalized',
            at: new Date('2026-12-08T10:11:11.000Z'),
            meta: { final_sha256: 'f'.repeat(64), source_sha256: 'a'.repeat(64) },
          },
          { type: 'status.completed', at: COMPLETED_AT },
        ]
      : [];
  for (const e of events) {
    const hash = createHash('sha256').update(prev + e.type).digest('hex');
    await prisma.signatureEvent.create({
      data: {
        organizationId: org.id,
        signatureRequestId: req.id,
        type: e.type,
        occurredAt: e.at,
        actorType: 'system',
        metadata: { type: e.type, ...(e.meta ?? {}) },
        prevHash: prev,
        eventHash: hash,
      },
    });
    prev = hash;
  }
  return { orgId: org.id, requestId: req.id };
}

beforeAll(async () => {
  await prisma.$connect();
  await runtime.$connect();
  const u = await prisma.user.create({ data: { email: `${RUN}@seal.test`, passwordHash: 'x' } });
  userId = u.id;
});

afterAll(async () => {
  for (const id of orgIds) {
    await prisma
      .$executeRawUnsafe(`DELETE FROM evidence_package WHERE organization_id = '${id}'::uuid`)
      .catch(() => undefined);
    await prisma
      .$executeRawUnsafe(`DELETE FROM signature_event WHERE organization_id = '${id}'::uuid`)
      .catch(() => undefined);
  }
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } }).catch(() => undefined);
  await runtime.$disconnect();
  await prisma.$disconnect();
});

describe('scellement de la preuve', () => {
  it('demande non terminée -> 409 REQUEST_NOT_COMPLETED, rien d’écrit', async () => {
    const { orgId, requestId } = await seed({ otp: true, status: 'draft' });
    const before = puts;
    await expect(evidence.exportPackage(orgId, requestId)).rejects.toMatchObject({
      response: { code: 'REQUEST_NOT_COMPLETED' },
    });
    expect(puts).toBe(before);
    expect(await prisma.evidencePackage.count({ where: { signatureRequestId: requestId } })).toBe(0);
  });

  it('deux exports -> même empreinte, même sceau, aucun re-scellement', async () => {
    const { orgId, requestId } = await seed({ otp: false, status: 'completed' });
    const first = await evidence.exportPackage(orgId, requestId);
    const putsAfterFirst = puts;
    await new Promise((r) => setTimeout(r, 20));
    const second = await evidence.exportPackage(orgId, requestId);
    expect(second.manifest_sha256).toBe(first.manifest_sha256);
    expect(second.seal).toEqual(first.seal);
    expect(second.verify_bundle).toEqual(first.verify_bundle);
    expect(puts).toBe(putsAfterFirst);
    // La vue `GET …/evidence` recalcule le même manifeste.
    const view = await evidence.buildManifest(orgId, requestId);
    expect(view.manifestSha256).toBe(first.manifest_sha256);
  });

  it('manifeste scellé : completed_at de l’événement de fin, destinataires complets, auth_method selon la politique', async () => {
    const noOtp = await seed({ otp: false, status: 'completed' });
    const a = await evidence.exportPackage(noOtp.orgId, noOtp.requestId);
    const stored = JSON.parse(a.verify_bundle['manifest.json']);
    expect(stored.completed_at).toBe(COMPLETED_AT.toISOString());
    expect(stored.recipients[0]).toMatchObject({
      name: 'Alice',
      auth_method: 'email_link',
      consent_version: '2026-01',
      consented_at: '2026-12-08T10:11:00.000Z',
    });
    expect(stored.recipients[0].email_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.recipients[0].consent_text_sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(
      createHash('sha256').update(a.verify_bundle['manifest.json']).digest('hex'),
    ).toBe(a.manifest_sha256);

    const withOtp = await seed({ otp: true, status: 'completed' });
    const b = await evidence.exportPackage(withOtp.orgId, withOtp.requestId);
    expect(JSON.parse(b.verify_bundle['manifest.json']).recipients[0].auth_method).toBe(
      'email_link+otp',
    );
  });
});
