import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, sign } from 'node:crypto';
import { resolveSealKey } from '@gopaas-sign/server-runtime';
import { PrismaService } from '../prisma/prisma.service';
import { S3StorageService } from '../storage/s3-storage.service';
import { organizationRequiresOtp } from '../common/utils/otp-policy';

export interface ExportExtras {
  sourceSha256?: string | null;
  finalSha256?: string | null;
  signedObjectKey?: string | null;
  sourceObjectKey?: string | null;
}

/** BigInt -> nombre JSON, ou chaîne au-delà de Number.MAX_SAFE_INTEGER. */
export function bigintToJson(value: bigint): number | string {
  return value <= BigInt(Number.MAX_SAFE_INTEGER) &&
    value >= -BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(value)
    : value.toString();
}

function serializeDocument<T extends { sizeBytes: bigint }>(doc: T) {
  return { ...doc, sizeBytes: bigintToJson(doc.sizeBytes) };
}

/**
 * JSON canonique : clés triées à tous les niveaux. (Un tableau de clés passé à
 * `JSON.stringify` filtre aussi les objets imbriqués : les destinataires
 * perdaient leurs champs dans le manifeste scellé.)
 */
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v as object)
          .sort()
          .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

const notCompleted = () =>
  new ConflictException({
    code: 'REQUEST_NOT_COMPLETED',
    message: 'Signature request is not completed yet',
  });

@Injectable()
export class EvidenceService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(S3StorageService) private readonly storage: S3StorageService,
  ) {}

  /**
   * Append-only event hash: SHA-256(prev_hash || canonical(payload)).
   */
  hashEvent(prevHash: string, payload: unknown): string {
    const canonical = JSON.stringify(payload, Object.keys(payload as object).sort());
    return createHash('sha256').update(prevHash + canonical).digest('hex');
  }

  async buildManifest(
    organizationId: string,
    requestId: string,
    extras: ExportExtras = {},
  ) {
    const req = await this.prisma.withOrganization(organizationId, (tx) =>
      tx.signatureRequest.findFirst({
        where: { id: requestId, organizationId },
        include: {
          recipients: { orderBy: { orderIndex: 'asc' } },
          events: { orderBy: { occurredAt: 'asc' } },
          document: true,
          organization: { select: { settings: true } },
        },
      }),
    );
    if (!req) {
      throw new NotFoundException({
        code: 'REQUEST_NOT_FOUND',
        message: 'Signature request not found',
      });
    }

    const finalized = [...req.events]
      .reverse()
      .find((e) => e.type === 'pdf.finalized');
    const finalizedMeta = (finalized?.metadata ?? {}) as Record<string, unknown>;

    const eventsRootHash =
      req.events.length > 0
        ? req.events[req.events.length - 1].eventHash
        : '0'.repeat(64);

    const sourceSha256 =
      extras.sourceSha256 ??
      (typeof finalizedMeta.source_sha256 === 'string'
        ? finalizedMeta.source_sha256
        : null) ??
      req.document?.sha256 ??
      null;
    const finalSha256 =
      extras.finalSha256 ??
      (typeof finalizedMeta.final_sha256 === 'string'
        ? finalizedMeta.final_sha256
        : null);

    // Instant de fin = événement `status.completed` (stable d'un calcul à l'autre).
    const completedEvent = [...req.events]
      .reverse()
      .find((e) => e.type === 'status.completed');
    // Politique d'authentification appliquée par le portail (OTP exigé ou non).
    const authMethod = organizationRequiresOtp(req.organization.settings)
      ? 'email_link+otp'
      : 'email_link';

    const manifest = {
      schema_version: '1.0',
      request_id: req.id,
      organization_id: organizationId,
      external_reference: req.externalReference,
      completed_at: completedEvent?.occurredAt.toISOString() ?? null,
      source_sha256: sourceSha256,
      final_sha256: finalSha256,
      ordering: req.ordering,
      recipients: req.recipients.map((r) => ({
        id: r.id,
        email_hash: createHash('sha256').update(r.email).digest('hex'),
        name: r.name,
        locale: r.locale,
        auth_method: authMethod,
        consented_at: r.consentedAt?.toISOString() ?? null,
        consent_version: r.consentVersion,
        consent_text_sha256: r.consentText
          ? createHash('sha256').update(r.consentText).digest('hex')
          : null,
        completed_at:
          r.status === 'completed' ? r.consentedAt?.toISOString() ?? null : null,
      })),
      events_root_hash: eventsRootHash,
      signing_mode: 'simple_visual',
      platform: 'gopaas-sign',
    };

    const manifestJson = canonicalJson(manifest);
    const manifestSha256 = createHash('sha256').update(manifestJson).digest('hex');
    return {
      manifest,
      manifestJson,
      manifestSha256,
      eventsRootHash,
      events: req.events,
      // sizeBytes est un BigInt Prisma, que JSON.stringify ne sait pas sérialiser.
      document: req.document ? serializeDocument(req.document) : null,
      status: req.status,
      signedObjectKey:
        extras.signedObjectKey ??
        (typeof finalizedMeta.object_key === 'string'
          ? finalizedMeta.object_key
          : null),
      sourceObjectKey: extras.sourceObjectKey ?? req.document?.objectKey ?? null,
    };
  }

  /** PDF final signé : l'objet référencé par l'événement pdf.finalized (celui de la preuve). */
  async getSignedDocument(organizationId: string, requestId: string) {
    const built = await this.buildManifest(organizationId, requestId);
    if (built.status !== 'completed' || !built.signedObjectKey) {
      throw new ConflictException({
        code: 'REQUEST_NOT_COMPLETED',
        message: 'Signature request is not completed yet',
      });
    }
    const pdf = await this.storage.getObjectBuffer(built.signedObjectKey);
    return { pdf, sha256: built.manifest.final_sha256 };
  }

  /** Ed25519 seal — prefers PLATFORM_ED25519_PRIVATE_KEY. */
  sealManifest(manifestSha256: string): {
    sealAlg: string;
    sealSig: string;
    kid: string;
    publicKeyPem: string;
  } {
    const { privatePem, publicPem, kid } = resolveSealKey(process.env);
    const sig = sign(null, Buffer.from(manifestSha256, 'hex'), privatePem);
    return {
      sealAlg: 'Ed25519',
      sealSig: sig.toString('base64'),
      kid,
      publicKeyPem: publicPem,
    };
  }

  /**
   * Dossier de preuve scellé : seulement pour une demande terminée (sinon
   * `409 REQUEST_NOT_COMPLETED`), scellé une seule fois. Les appels suivants
   * renvoient le paquet stocké (S3 + `evidence_package`), sans re-scellement.
   */
  async exportPackage(
    organizationId: string,
    requestId: string,
    extras: ExportExtras = {},
  ) {
    const state = await this.prisma.withOrganization(organizationId, async (tx) => ({
      req: await tx.signatureRequest.findFirst({
        where: { id: requestId, organizationId },
        select: { status: true },
      }),
      existing: await tx.evidencePackage.findUnique({
        where: { signatureRequestId: requestId },
      }),
    }));
    if (!state.req) {
      throw new NotFoundException({
        code: 'REQUEST_NOT_FOUND',
        message: 'Signature request not found',
      });
    }
    if (state.req.status !== 'completed') throw notCompleted();
    if (state.existing) return this.storedPackage(organizationId, requestId, state.existing);

    const built = await this.buildManifest(organizationId, requestId, extras);
    const seal = this.sealManifest(built.manifestSha256);
    const prefix = (name: string) =>
      this.storage.buildEvidenceKey(organizationId, requestId, name);

    const eventsJsonl = built.events
      .map((e) =>
        JSON.stringify({
          event_hash: e.eventHash,
          prev_hash: e.prevHash,
          type: e.type,
          payload: e.metadata,
          occurred_at: e.occurredAt.toISOString(),
        }),
      )
      .join('\n');

    await this.storage.putObject(
      prefix('manifest.json'),
      Buffer.from(built.manifestJson, 'utf8'),
      'application/json',
    );
    await this.storage.putObject(
      prefix('manifest.sha256'),
      Buffer.from(built.manifestSha256, 'utf8'),
      'text/plain',
    );
    await this.storage.putObject(
      prefix('seal.sig'),
      Buffer.from(seal.sealSig, 'utf8'),
      'text/plain',
    );
    await this.storage.putObject(
      prefix('seal.alg'),
      Buffer.from(seal.sealAlg, 'utf8'),
      'text/plain',
    );
    await this.storage.putObject(
      prefix('events.jsonl'),
      Buffer.from(eventsJsonl, 'utf8'),
      'application/x-ndjson',
    );
    await this.storage.putObject(
      prefix('certs/platform-ed25519.pub.pem'),
      Buffer.from(seal.publicKeyPem, 'utf8'),
      'application/x-pem-file',
    );

    if (built.sourceObjectKey) {
      try {
        const sourcePdf = await this.storage.getObjectBuffer(built.sourceObjectKey);
        await this.storage.putObject(prefix('source.pdf'), sourcePdf);
        if (built.manifest.source_sha256) {
          await this.storage.putObject(
            prefix('source.sha256'),
            Buffer.from(String(built.manifest.source_sha256), 'utf8'),
            'text/plain',
          );
        }
      } catch {
        /* source optional if already missing */
      }
    }
    if (built.signedObjectKey) {
      try {
        const finalPdf = await this.storage.getObjectBuffer(built.signedObjectKey);
        await this.storage.putObject(prefix('final.pdf'), finalPdf);
        if (built.manifest.final_sha256) {
          await this.storage.putObject(
            prefix('final.sha256'),
            Buffer.from(String(built.manifest.final_sha256), 'utf8'),
            'text/plain',
          );
        }
      } catch {
        /* final optional until compose */
      }
    }

    const objectKey = prefix('manifest.json');
    let pkg: { id: string };
    try {
      pkg = await this.prisma.withOrganization(organizationId, (tx) =>
        tx.evidencePackage.create({
          data: {
            organizationId,
            signatureRequestId: requestId,
            manifestObjectKey: objectKey,
            manifestSha256: built.manifestSha256,
            sealAlg: seal.sealAlg,
            sealRef: `${seal.kid}:${seal.sealSig}`,
          },
        }),
      );
    } catch (err) {
      // Export concurrent déjà scellé : le paquet stocké fait foi (contenu
      // identique, le manifeste étant déterministe).
      if ((err as { code?: string }).code !== 'P2002') throw err;
      const existing = await this.prisma.withOrganization(organizationId, (tx) =>
        tx.evidencePackage.findUniqueOrThrow({ where: { signatureRequestId: requestId } }),
      );
      return this.storedPackage(organizationId, requestId, existing);
    }

    return {
      evidence_package_id: pkg.id,
      manifest: built.manifest,
      manifest_sha256: built.manifestSha256,
      seal: {
        sealAlg: seal.sealAlg,
        sealSig: seal.sealSig,
        kid: seal.kid,
      },
      public_key_pem: seal.publicKeyPem,
      object_key: objectKey,
      events_jsonl: eventsJsonl,
      verify_bundle: {
        'manifest.json': built.manifestJson,
        'manifest.sha256': built.manifestSha256,
        'seal.sig': seal.sealSig,
        'seal.alg': seal.sealAlg,
        'events.jsonl': eventsJsonl,
        'certs/platform-ed25519.pub.pem': seal.publicKeyPem,
      },
    };
  }

  /** Paquet déjà scellé, relu tel quel (S3 + ligne `evidence_package`). */
  private async storedPackage(
    organizationId: string,
    requestId: string,
    pkg: { id: string; manifestObjectKey: string; manifestSha256: string; sealAlg: string; sealRef: string | null },
  ) {
    const prefix = (name: string) =>
      this.storage.buildEvidenceKey(organizationId, requestId, name);
    const read = async (name: string) =>
      (await this.storage.getObjectBuffer(prefix(name))).toString('utf8');
    const manifestJson = (await this.storage.getObjectBuffer(pkg.manifestObjectKey)).toString(
      'utf8',
    );
    const eventsJsonl = await read('events.jsonl');
    const publicKeyPem = await read('certs/platform-ed25519.pub.pem');
    const ref = pkg.sealRef ?? '';
    const cut = ref.lastIndexOf(':');
    const kid = cut >= 0 ? ref.slice(0, cut) : '';
    const sealSig = cut >= 0 ? ref.slice(cut + 1) : ref;
    return {
      evidence_package_id: pkg.id,
      manifest: JSON.parse(manifestJson) as Record<string, unknown>,
      manifest_sha256: pkg.manifestSha256,
      seal: { sealAlg: pkg.sealAlg, sealSig, kid },
      public_key_pem: publicKeyPem,
      object_key: pkg.manifestObjectKey,
      events_jsonl: eventsJsonl,
      verify_bundle: {
        'manifest.json': manifestJson,
        'manifest.sha256': pkg.manifestSha256,
        'seal.sig': sealSig,
        'seal.alg': pkg.sealAlg,
        'events.jsonl': eventsJsonl,
        'certs/platform-ed25519.pub.pem': publicKeyPem,
      },
    };
  }
}
