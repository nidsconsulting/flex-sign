import { Controller, Get, Headers, Inject, Param, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { S3StorageService } from '../storage/s3-storage.service';
import { PublicSigningService, SIGNING_ACCESS_HEADER } from './public-signing.service';

/** `Content-Disposition` inline sûr : nom ASCII, plus `filename*` si besoin. */
function inlineDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7E]|["\\]/g, '_') || 'document.pdf';
  return ascii === name
    ? `inline; filename="${ascii}"`
    : `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * PDF à signer, servi au portail (lecture pdf.js + téléchargement). Mêmes
 * contrôles que `GET …/request` : tour du signataire, OTP vérifié, en-tête
 * `X-Signing-Access`. Jamais mis en cache (`no-store`).
 */
@ApiTags('public')
@Controller('public/sessions')
export class PublicDocumentController {
  constructor(
    @Inject(PublicSigningService) private readonly publicSigning: PublicSigningService,
    @Inject(S3StorageService) private readonly storage: S3StorageService,
  ) {}

  @Get(':id/document')
  async document(
    @Param('id') id: string,
    @Headers(SIGNING_ACCESS_HEADER) access: string | undefined,
    @Res() res: Response,
  ) {
    const ref = await this.publicSigning.getDocumentRef(id, access);
    const pdf = await this.storage.getObjectBuffer(ref.objectKey);
    res
      .status(200)
      .set({
        'Content-Type': 'application/pdf',
        'Content-Length': String(pdf.length),
        'Content-Disposition': inlineDisposition(ref.filename),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      .end(pdf);
  }
}
