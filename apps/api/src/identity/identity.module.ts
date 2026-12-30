import { Module } from '@nestjs/common';
import { IdentityController } from './identity.controller';
import { IdentityService } from './identity.service';
import { SessionAuthGuard } from '../common/guards/session-auth.guard';
import { ApiKeyAuthGuard } from '../common/guards/api-key-auth.guard';
import { CombinedAuthGuard } from '../common/guards/combined-auth.guard';

@Module({
  controllers: [IdentityController],
  providers: [
    IdentityService,
    SessionAuthGuard,
    ApiKeyAuthGuard,
    CombinedAuthGuard,
  ],
  exports: [
    IdentityService,
    SessionAuthGuard,
    ApiKeyAuthGuard,
    CombinedAuthGuard,
  ],
})
export class IdentityModule {}
