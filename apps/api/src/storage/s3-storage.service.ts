import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

@Injectable()
export class S3StorageService implements OnModuleInit {
  private readonly logger = new Logger(S3StorageService.name);
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor() {
    const endpoint = process.env.S3_ENDPOINT;
    this.bucket = process.env.S3_BUCKET ?? 'gopaas-sign';
    this.client = new S3Client({
      region: process.env.S3_REGION ?? 'eu-west-1',
      endpoint,
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false' && Boolean(endpoint),
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID ?? 'test',
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? 'test',
      },
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      try {
        await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
        this.logger.log(`Created S3 bucket ${this.bucket}`);
      } catch (err) {
        this.logger.warn(
          `Could not ensure bucket ${this.bucket}: ${(err as Error).message}`,
        );
      }
    }
  }

  buildDocumentKey(
    organizationId: string,
    documentId: string,
    sha256: string,
  ): string {
    return `org/${organizationId}/documents/${documentId}/${sha256}.pdf`;
  }

  buildSignedKey(
    organizationId: string,
    requestId: string,
    sha256: string,
  ): string {
    return `org/${organizationId}/signed/${requestId}/${sha256}.pdf`;
  }

  buildEvidenceKey(
    organizationId: string,
    requestId: string,
    filename: string,
  ): string {
    return `org/${organizationId}/evidence/${requestId}/${filename}`;
  }

  async putObject(
    key: string,
    body: Buffer,
    contentType = 'application/pdf',
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
    this.logger.debug(`Stored object ${key}`);
  }

  async getObjectBuffer(key: string): Promise<Buffer> {
    const res = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    const bytes = await res.Body?.transformToByteArray();
    if (!bytes) {
      throw new Error(`Empty S3 object: ${key}`);
    }
    return Buffer.from(bytes);
  }

  async getPresignedGetUrl(key: string, expiresInSeconds = 300): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { expiresIn: expiresInSeconds },
    );
  }
}
