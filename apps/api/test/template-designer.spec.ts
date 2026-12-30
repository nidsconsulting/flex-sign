import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { config } from 'dotenv';
import { BadRequestException, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { IdentityService } from '../src/identity/identity.service';
import { SessionAuthGuard } from '../src/common/guards/session-auth.guard';
import { ApiKeyAuthGuard } from '../src/common/guards/api-key-auth.guard';
import { CombinedAuthGuard } from '../src/common/guards/combined-auth.guard';
import { DocumentsController } from '../src/documents/documents.controller';
import { DocumentsService } from '../src/documents/documents.service';
import {
  PublishVersionDto,
  TemplatesController,
} from '../src/templates/templates.controller';
import { TemplatesService } from '../src/templates/templates.service';
import { S3StorageService } from '../src/storage/s3-storage.service';
import { configureApp, createValidationPipe } from '../src/bootstrap/configure-app';

/**
 * Designer de modèles : la console lit le PDF source via l'API (`/file`) et
 * publie des champs validés (bornes de page, type, rôle, document de l'org).
 * Vrais contrôleurs, gardes et services, sous le rôle runtime (RLS).
 */

const RUN = `tpld${Date.now()}`;
const prisma = new PrismaService(ownerDb());
const RUNTIME_URL =
  'postgresql://gopaas_sign_app:gopaas_sign_app_dev@localhost:5432/gopaas_sign?schema=public';
const runtime = new PrismaService({ datasources: { db: { url: RUNTIME_URL } } });

const PDF = Buffer.from('%PDF-1.4\n% devis modele\n%%EOF\n');
const objects = new Map<string, Buffer>();
const storage = {
  getObjectBuffer: async (key: string) => {
    const b = objects.get(key);
    if (!b) throw new Error(`no object ${key}`);
    return b;
  },
} as unknown as S3StorageService;

let app: INestApplication;
let base: string;
let orgId: string;
let otherOrgId: string;
let docId: string;
let otherDocId: string;
let templateId: string;
const tokens: Record<string, string> = {};

async function call(who: string, method: 'GET' | 'POST', path: string, body?: unknown) {
  const headers: Record<string, string> = { 'x-session-token': tokens[who] };
  if (body !== undefined) headers['content-type'] = 'application/json';
  return fetch(base + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function member(name: string, role: 'member' | 'viewer') {
  const u = await prisma.user.create({
    data: { email: `${RUN}-${name}@tpld.test`, passwordHash: 'x' },
  });
  await prisma.membership.create({ data: { organizationId: orgId, userId: u.id, role } });
  const raw = randomBytes(32).toString('base64url');
  await prisma.session.create({
    data: {
      userId: u.id,
      tokenHash: createHash('sha256').update(raw).digest('hex'),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  tokens[name] = raw;
}

async function document(organizationId: string, name: string) {
  const key = `org/${organizationId}/documents/${RUN}-${name}.pdf`;
  objects.set(key, PDF);
  const d = await prisma.document.create({
    data: {
      organizationId,
      objectKey: key,
      sha256: createHash('sha256').update(PDF).digest('hex'),
      sizeBytes: BigInt(PDF.length),
      originalFilename: `${name}.pdf`,
    },
  });
  return d.id;
}

const FIELD = {
  page: 1,
  x: 0.6,
  y: 0.8,
  width: 0.3,
  height: 0.07,
  type: 'signature',
  required: true,
  role_key: 'signer',
};

beforeAll(async () => {
  await prisma.$connect();
  await runtime.$connect();
  orgId = (await prisma.organization.create({ data: { name: `Org ${RUN}` } })).id;
  otherOrgId = (await prisma.organization.create({ data: { name: `Other ${RUN}` } })).id;
  await member('member', 'member');
  await member('viewer', 'viewer');
  docId = await document(orgId, 'devis');
  otherDocId = await document(otherOrgId, 'autre');
  templateId = (
    await prisma.template.create({ data: { organizationId: orgId, name: `Devis ${RUN}` } })
  ).id;

  const mod = await Test.createTestingModule({
    controllers: [DocumentsController, TemplatesController],
    providers: [
      { provide: PrismaService, useValue: runtime },
      { provide: IdentityService, useValue: new IdentityService(runtime) },
      { provide: S3StorageService, useValue: storage },
      { provide: DocumentsService, useValue: new DocumentsService(runtime, storage) },
      { provide: TemplatesService, useValue: new TemplatesService(runtime) },
      SessionAuthGuard,
      ApiKeyAuthGuard,
      CombinedAuthGuard,
    ],
  }).compile();
  app = mod.createNestApplication();
  configureApp(app, { NODE_ENV: 'test' } as NodeJS.ProcessEnv);
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost') + '/api/v1';
}, 60_000);

afterAll(async () => {
  await app?.close();
  await prisma.organization
    .deleteMany({ where: { id: { in: [orgId, otherOrgId] } } })
    .catch(() => undefined);
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } }).catch(() => undefined);
  await runtime.$disconnect();
  await prisma.$disconnect();
});

describe('GET /documents/:id/file', () => {
  it('sert le PDF source à un membre (sans cache)', async () => {
    const res = await call('viewer', 'GET', `/documents/${docId}/file`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/pdf');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(Buffer.from(await res.arrayBuffer()).equals(PDF)).toBe(true);
  });

  it("refuse le document d'une autre organisation -> 404", async () => {
    const res = await call('member', 'GET', `/documents/${otherDocId}/file`);
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('DOCUMENT_NOT_FOUND');
  });

  it('identifiant non UUID -> 400', async () => {
    expect((await call('member', 'GET', '/documents/abc/file')).status).toBe(400);
  });
});

describe('POST /templates/:id/versions', () => {
  it('publie les champs et incrémente la version', async () => {
    const res = await call('member', 'POST', `/templates/${templateId}/versions`, {
      document_id: docId,
      fields: [FIELD, { ...FIELD, y: 0.1, type: 'date', role_key: 'signer_2' }],
    });
    expect(res.status).toBe(201);
    const v = await res.json();
    expect(v.version).toBe(1);
    expect(v.fields).toHaveLength(2);

    const tpl = await (await call('viewer', 'GET', `/templates/${templateId}`)).json();
    expect(tpl.currentVersion).toBe(1);
    expect(tpl.versions[0].documentId).toBe(docId);
    const sig = tpl.versions[0].fields.find((f: { type: string }) => f.type === 'signature');
    expect(sig).toMatchObject({ page: 1, x: 0.6, y: 0.8, roleKey: 'signer' });

    const again = await call('member', 'POST', `/templates/${templateId}/versions`, {
      document_id: docId,
      fields: [FIELD],
    });
    expect((await again.json()).version).toBe(2);
  });

  it('champ qui dépasse de la page -> 400 FIELD_OUT_OF_PAGE', async () => {
    const res = await call('member', 'POST', `/templates/${templateId}/versions`, {
      document_id: docId,
      fields: [{ ...FIELD, x: 0.9, width: 0.3 }],
    });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('FIELD_OUT_OF_PAGE');
  });

  it("document d'une autre organisation -> 404 DOCUMENT_NOT_FOUND", async () => {
    const res = await call('member', 'POST', `/templates/${templateId}/versions`, {
      document_id: otherDocId,
      fields: [FIELD],
    });
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('DOCUMENT_NOT_FOUND');
  });
});

/**
 * Validation du corps : le pipe global de production appliqué au DTO.
 * (Sous vitest/esbuild, sans métadonnées de types, le pipe ne voit pas le DTO
 * d'un `@Body()` : on l'applique donc directement, comme le fait Nest compilé.)
 */
describe('PublishVersionDto (pipe de validation global)', () => {
  const pipe = createValidationPipe();
  const check = (body: unknown) =>
    pipe.transform(body, { type: 'body', metatype: PublishVersionDto, data: '' });
  const DOC = '00000000-0000-4000-8000-000000000001';

  it('accepte des champs valides', async () => {
    await expect(check({ document_id: DOC, fields: [FIELD] })).resolves.toBeInstanceOf(
      PublishVersionDto,
    );
  });

  it.each([
    ['coordonnée hors 0..1', { x: 1.5 }],
    ['largeur nulle', { width: 0 }],
    ['page 0', { page: 0 }],
    ['page non entière', { page: 1.5 }],
    ['type inconnu', { type: 'stamp' }],
    ['rôle invalide', { role_key: 'Signer 1' }],
    ['propriété inconnue', { color: 'red' }],
  ])('%s -> 400', async (_label, patch) => {
    await expect(
      check({ document_id: DOC, fields: [{ ...FIELD, ...patch }] }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('document_id non UUID -> 400', async () => {
    await expect(check({ document_id: 'x', fields: [FIELD] })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
