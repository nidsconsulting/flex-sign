import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as argon2 from 'argon2';
import { Reflector } from '@nestjs/core';
import { config } from 'dotenv';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { S3StorageService } from '../src/storage/s3-storage.service';
import { EvidenceService } from '../src/evidence/evidence.service';
import {
  EvidenceController,
  SignedDocumentController,
} from '../src/evidence/evidence.controller';
import { SessionAuthGuard } from '../src/common/guards/session-auth.guard';
import { ApiKeyAuthGuard } from '../src/common/guards/api-key-auth.guard';
import { IdentityService } from '../src/identity/identity.service';
import { CombinedAuthGuard } from '../src/common/guards/combined-auth.guard';
import { GlobalExceptionFilter } from '../src/common/filters/global-exception.filter';

/** Stockage en mémoire (pas de S3 dans ce test). */
class MemoryStorage {
  readonly objects = new Map<string, Buffer>();
  buildEvidenceKey(org: string, req: string, name: string) {
    return `org/${org}/evidence/${req}/${name}`;
  }
  async putObject(key: string, body: Buffer) {
    this.objects.set(key, body);
  }
  async getObjectBuffer(key: string) {
    const b = this.objects.get(key);
    if (!b) throw new Error(`missing ${key}`);
    return b;
  }
}

const RUN = `archive${Date.now()}`;
// Propriétaire (seed/cleanup, contourne la RLS) et rôle runtime (utilisé par l'API).
const prisma = new PrismaService(ownerDb());
const RUNTIME_URL =
  'postgresql://gopaas_sign_app:gopaas_sign_app_dev@localhost:5432/gopaas_sign?schema=public';
const runtime = new PrismaService({ datasources: { db: { url: RUNTIME_URL } } });
const keys = new Map<string, string>();
const storage = new MemoryStorage();
const orgIds: string[] = [];
let userId: string;
let app: INestApplication;
let base: string;

const PDF = Buffer.from('%PDF-1.4\n% signed quote test\n%%EOF\n');
const PDF_SHA = createHash('sha256').update(PDF).digest('hex');

async function seedRequest(orgId: string, status: 'completed' | 'in_progress') {
  const doc = await prisma.document.create({
    data: {
      organizationId: orgId,
      objectKey: `org/${orgId}/documents/${randomUUID()}.pdf`,
      sha256: 'a'.repeat(64),
      sizeBytes: BigInt(1234),
      originalFilename: 'devis.pdf',
    },
  });
  const req = await prisma.signatureRequest.create({
    data: { organizationId: orgId, status, documentId: doc.id, createdBy: userId },
  });
  if (status === 'completed') {
    const key = `org/${orgId}/signed/${req.id}/${PDF_SHA}.pdf`;
    storage.objects.set(key, PDF);
    await prisma.signatureEvent.create({
      data: {
        organizationId: orgId,
        signatureRequestId: req.id,
        type: 'pdf.finalized',
        actorType: 'system',
        metadata: {
          source_sha256: doc.sha256,
          final_sha256: PDF_SHA,
          object_key: key,
        },
        prevHash: '0'.repeat(64),
        eventHash: 'b'.repeat(64),
      },
    });
  }
  return req.id;
}

const get = (path: string, org: string) =>
  fetch(`${base}${path}`, { headers: { authorization: `Bearer ${keys.get(org)}` } });

beforeAll(async () => {
  await prisma.$connect();
  await runtime.$connect();
  const who = await runtime.$queryRaw<{ u: string }[]>`SELECT current_user AS u`;
  expect(who[0].u).toBe('gopaas_sign_app');
  const u = await prisma.user.create({
    data: { email: `${RUN}@archive.test`, passwordHash: 'x' },
  });
  userId = u.id;
  const mod = await Test.createTestingModule({
    controllers: [EvidenceController, SignedDocumentController],
    providers: [
      { provide: PrismaService, useValue: runtime },
      { provide: S3StorageService, useValue: storage },
      { provide: IdentityService, useValue: new IdentityService(runtime) },
      Reflector,
      SessionAuthGuard,
      ApiKeyAuthGuard,
      CombinedAuthGuard,
      EvidenceService,
    ],
  }).compile();
  app = mod.createNestApplication();
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost') + '/api/v1';
});

afterAll(async () => {
  await app?.close();
  for (const id of orgIds) {
    await prisma.$executeRawUnsafe(
      `DELETE FROM signature_event WHERE organization_id = '${id}'::uuid`,
    ).catch(() => undefined);
  }
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } }).catch(() => undefined);
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } }).catch(() => undefined);
  await runtime.$disconnect();
  await prisma.$disconnect();
});

async function newOrg(name: string) {
  const o = await prisma.organization.create({ data: { name: `Org ${RUN} ${name}` } });
  orgIds.push(o.id);
  const raw = `gsk_${randomBytes(24).toString('base64url')}`;
  await prisma.apiCredential.create({
    data: {
      organizationId: o.id,
      name: 'test',
      keyPrefix: raw.slice(0, 12),
      keyHash: await argon2.hash(raw, { type: argon2.argon2id }),
      scopes: [],
    },
  });
  keys.set(o.id, raw);
  return o.id;
}

describe('récupération du PDF signé et de la preuve', () => {
  it('signed-document : 200 application/pdf, SHA-256 identique à celui de la preuve', async () => {
    const org = await newOrg('a');
    const id = await seedRequest(org, 'completed');

    const res = await get(`/signature-requests/${id}/signed-document`, org);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/pdf');
    const body = Buffer.from(await res.arrayBuffer());
    const sha = createHash('sha256').update(body).digest('hex');

    const ev = await get(`/signature-requests/${id}/evidence`, org);
    const json = await ev.json();
    expect(json.manifest.final_sha256).toBe(sha);
  });

  it('signed-document : 409 REQUEST_NOT_COMPLETED tant que la demande n’est pas terminée', async () => {
    const org = await newOrg('b');
    const id = await seedRequest(org, 'in_progress');
    const res = await get(`/signature-requests/${id}/signed-document`, org);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('REQUEST_NOT_COMPLETED');
  });

  it('signed-document : 404 pour une demande d’une autre organisation', async () => {
    const orgA = await newOrg('c');
    const orgB = await newOrg('d');
    const id = await seedRequest(orgA, 'completed');
    const res = await get(`/signature-requests/${id}/signed-document`, orgB);
    expect(res.status).toBe(404);
  });

  it('evidence : 200 JSON, tailles BigInt en nombres', async () => {
    const org = await newOrg('e');
    const id = await seedRequest(org, 'completed');
    const res = await get(`/signature-requests/${id}/evidence`, org);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.document.sizeBytes).toBe(1234);
  });

  it('evidence : 404 pour une demande d’une autre organisation', async () => {
    const orgA = await newOrg('f');
    const orgB = await newOrg('g');
    const id = await seedRequest(orgA, 'completed');
    const res = await get(`/signature-requests/${id}/evidence`, orgB);
    expect(res.status).toBe(404);
  });

  it('sans identifiants -> 401 sur signed-document et evidence', async () => {
    const org = await newOrg('h');
    const id = await seedRequest(org, 'completed');
    for (const p of ['signed-document', 'evidence']) {
      const res = await fetch(`${base}/signature-requests/${id}/${p}`);
      expect(res.status, p).toBe(401);
    }
  });

  it('clé API invalide -> 401', async () => {
    const org = await newOrg('i');
    const id = await seedRequest(org, 'completed');
    const res = await fetch(`${base}/signature-requests/${id}/signed-document`, {
      headers: { authorization: 'Bearer gsk_doesnotexist0000000000000000' },
    });
    expect(res.status).toBe(401);
  });
});
