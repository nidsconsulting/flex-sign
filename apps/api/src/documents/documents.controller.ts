import {
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { memoryStorage } from 'multer';
import {
  OrgContext,
  OrgContextPayload,
} from '../common/decorators/org-context.decorator';
import { CombinedAuthGuard } from '../common/guards/combined-auth.guard';
import { Roles, WRITER_ROLES } from '../common/decorators/roles.decorator';
import { DocumentsService } from './documents.service';

/** `Content-Disposition` inline sûr : nom ASCII, plus `filename*` si besoin. */
function inlineDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7E]|["\\]/g, '_') || 'document.pdf';
  return ascii === name
    ? `inline; filename="${ascii}"`
    : `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

@ApiTags('documents')
@Controller('documents')
@UseGuards(CombinedAuthGuard)
export class DocumentsController {
  constructor(@Inject(DocumentsService) private readonly documents: DocumentsService) {}

  @Post()
  @Roles(WRITER_ROLES)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 20 * 1024 * 1024 },
    }),
  )
  upload(
    @OrgContext() org: OrgContextPayload,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.documents.upload(org.organizationId, {
      buffer: file.buffer,
      originalname: file.originalname,
      size: file.size,
    });
  }

  @Get(':id')
  get(@OrgContext() org: OrgContextPayload, @Param('id') id: string) {
    return this.documents.getMetadata(org.organizationId, id);
  }

  /** PDF source pour la console (designer de modèles). Jamais mis en cache. */
  @Get(':id/file')
  async file(
    @OrgContext() org: OrgContextPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ) {
    const file = await this.documents.getFile(org.organizationId, id);
    res
      .status(200)
      .set({
        'Content-Type': 'application/pdf',
        'Content-Length': String(file.buffer.length),
        'Content-Disposition': inlineDisposition(file.filename),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      .end(file.buffer);
  }

  @Get(':id/content')
  content(@OrgContext() org: OrgContextPayload, @Param('id') id: string) {
    return this.documents.getContentUrl(org.organizationId, id);
  }
}
