import { Module, forwardRef } from '@nestjs/common';
import { EvidenceModule } from '../evidence/evidence.module';
import { PDF_SIGNING_PROVIDER } from './pdf-signing.types';
import { VisualPdfSigningProvider } from './visual-pdf-signing.provider';
import { FinalizationService } from './finalization.service';

@Module({
  imports: [forwardRef(() => EvidenceModule)],
  providers: [
    VisualPdfSigningProvider,
    FinalizationService,
    {
      provide: PDF_SIGNING_PROVIDER,
      useExisting: VisualPdfSigningProvider,
    },
  ],
  exports: [PDF_SIGNING_PROVIDER, VisualPdfSigningProvider, FinalizationService],
})
export class PdfSigningModule {}
