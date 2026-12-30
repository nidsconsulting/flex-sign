import { Controller, Get, Inject, Param, Post, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import {
  OrgContext,
  OrgContextPayload,
} from '../common/decorators/org-context.decorator';
import { CombinedAuthGuard } from '../common/guards/combined-auth.guard';
import { Roles, WRITER_ROLES } from '../common/decorators/roles.decorator';
import { resolveSealKey } from '@gopaas-sign/server-runtime';
import { EvidenceService } from './evidence.service';

@ApiTags('evidence')
@Controller('signature-requests/:id/evidence')
@UseGuards(CombinedAuthGuard)
export class EvidenceController {
  constructor(@Inject(EvidenceService) private readonly evidence: EvidenceService) {}

  @Get()
  get(@OrgContext() org: OrgContextPayload, @Param('id') id: string) {
    return this.evidence.buildManifest(org.organizationId, id);
  }

  // Premier appel : scelle et écrit la preuve (écriture) ; ensuite, relecture.
  @Post('export')
  @Roles(WRITER_ROLES)
  export(@OrgContext() org: OrgContextPayload, @Param('id') id: string) {
    return this.evidence.exportPackage(org.organizationId, id);
  }
}

@ApiTags('evidence')
@Controller('signature-requests/:id/signed-document')
@UseGuards(CombinedAuthGuard)
export class SignedDocumentController {
  constructor(@Inject(EvidenceService) private readonly evidence: EvidenceService) {}

  @Get()
  async get(
    @OrgContext() org: OrgContextPayload,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const { pdf, sha256 } = await this.evidence.getSignedDocument(
      org.organizationId,
      id,
    );
    res
      .status(200)
      .set({
        'Content-Type': 'application/pdf',
        'Content-Length': String(pdf.length),
        'Content-Disposition': `attachment; filename="signed-${id}.pdf"`,
        ...(sha256 ? { 'X-Content-SHA256': sha256 } : {}),
      })
      .end(pdf);
  }
}

@ApiTags('evidence')
@Controller('evidence')
export class EvidencePublicController {
  /** Clé publique de scellement, publique pour permettre la vérification hors ligne. */
  @Get('public-key')
  publicKey() {
    const { kid, publicPem } = resolveSealKey(process.env);
    return { kid, alg: 'Ed25519' as const, public_key_pem: publicPem };
  }
}
