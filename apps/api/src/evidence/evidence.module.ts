import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import {
  EvidenceController,
  EvidencePublicController,
  SignedDocumentController,
} from './evidence.controller';
import { EvidenceService } from './evidence.service';

@Module({
  imports: [IdentityModule],
  controllers: [EvidenceController, SignedDocumentController, EvidencePublicController],
  providers: [EvidenceService],
  exports: [EvidenceService],
})
export class EvidenceModule {}
