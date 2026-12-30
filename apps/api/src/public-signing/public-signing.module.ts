import { Module } from '@nestjs/common';
import { PdfSigningModule } from '../pdf-signing/pdf-signing.module';
import { PublicSigningController } from './public-signing.controller';
import { PublicDocumentController } from './public-document.controller';
import { PublicSigningService } from './public-signing.service';

@Module({
  imports: [PdfSigningModule],
  controllers: [PublicSigningController, PublicDocumentController],
  providers: [PublicSigningService],
  exports: [PublicSigningService],
})
export class PublicSigningModule {}
