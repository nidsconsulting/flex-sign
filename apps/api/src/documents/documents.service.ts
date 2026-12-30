import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { S3StorageService } from '../storage/s3-storage.service';

const MAX_BYTES = 20 * 1024 * 1024;
const PDF_MAGIC = Buffer.from('%PDF');

@Injectable()
export class DocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: S3StorageService,
  ) {}

  async upload(
    organizationId: string,
    file: { buffer: Buffer; originalname: string; size: number },
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException({
        code: 'FILE_REQUIRED',
        message: 'PDF file required',
      });
    }
    if (file.size > MAX_BYTES || file.buffer.length > MAX_BYTES) {
      throw new BadRequestException({
        code: 'FILE_TOO_LARGE',
        message: 'PDF exceeds 20MB limit',
      });
    }
    if (!file.buffer.subarray(0, 4).equals(PDF_MAGIC)) {
      throw new BadRequestException({
        code: 'INVALID_PDF',
        message: 'File is not a valid PDF (magic bytes)',
      });
    }

    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const documentId = randomUUID();
    const objectKey = this.storage.buildDocumentKey(
      organizationId,
      documentId,
      sha256,
    );

    await this.storage.putObject(objectKey, file.buffer);

    const doc = await this.prisma.withOrganization(organizationId, async (tx) =>
      tx.document.create({
        data: {
          id: documentId,
          organizationId,
          objectKey,
          sha256,
          mime: 'application/pdf',
          sizeBytes: BigInt(file.buffer.length),
          originalFilename: file.originalname || 'document.pdf',
          status: 'validated',
        },
      }),
    );
    return {
      id: doc.id,
      sha256: doc.sha256,
      mime: doc.mime,
      size_bytes: Number(doc.sizeBytes),
      original_filename: doc.originalFilename,
      status: doc.status,
      immutable: doc.immutable,
      created_at: doc.createdAt,
    };
  }

  async getMetadata(organizationId: string, id: string) {
    const doc = await this.prisma.withOrganization(organizationId, (tx) =>
      tx.document.findFirst({ where: { id, organizationId } }),
    );
    if (!doc) {
      throw new NotFoundException({
        code: 'DOCUMENT_NOT_FOUND',
        message: 'Document not found',
      });
    }
    return {
      id: doc.id,
      sha256: doc.sha256,
      mime: doc.mime,
      size_bytes: Number(doc.sizeBytes),
      original_filename: doc.originalFilename,
      status: doc.status,
      immutable: doc.immutable,
      created_at: doc.createdAt,
    };
  }

  /** Octets du PDF, lus côté serveur (pas d'URL S3 exposée au navigateur). */
  async getFile(organizationId: string, id: string) {
    const doc = await this.prisma.withOrganization(organizationId, (tx) =>
      tx.document.findFirst({ where: { id, organizationId } }),
    );
    if (!doc) {
      throw new NotFoundException({
        code: 'DOCUMENT_NOT_FOUND',
        message: 'Document not found',
      });
    }
    const buffer = await this.storage.getObjectBuffer(doc.objectKey);
    return { buffer, filename: doc.originalFilename, mime: doc.mime };
  }

  async getContentUrl(organizationId: string, id: string) {
    const doc = await this.prisma.withOrganization(organizationId, (tx) =>
      tx.document.findFirst({ where: { id, organizationId } }),
    );
    if (!doc) {
      throw new NotFoundException({
        code: 'DOCUMENT_NOT_FOUND',
        message: 'Document not found',
      });
    }
    const url = await this.storage.getPresignedGetUrl(doc.objectKey, 300);
    return { url, expires_in: 300 };
  }
}
