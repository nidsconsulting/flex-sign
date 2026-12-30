import { join } from 'node:path';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { StorageModule } from './storage/storage.module';
import { IdentityModule } from './identity/identity.module';
import { TenancyModule } from './tenancy/tenancy.module';
import { DocumentsModule } from './documents/documents.module';
import { TemplatesModule } from './templates/templates.module';
import { RequestsModule } from './requests/requests.module';
import { PublicSigningModule } from './public-signing/public-signing.module';
import { EvidenceModule } from './evidence/evidence.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { WebhookEventsModule } from './webhooks/webhook-events.service';
import { UsageModule } from './usage/usage.module';
import { PdfSigningModule } from './pdf-signing/pdf-signing.module';
import { IdempotencyInterceptor } from './common/interceptors/idempotency.interceptor';
import { QueueModule } from './queue/queue.module';
import { HealthModule } from './health/health.module';
import { AppThrottlingModule } from './common/throttling/throttling';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [
        join(__dirname, '../../../.env'),
        join(__dirname, '../.env'),
      ],
    }),
    AppThrottlingModule,
    PrismaModule,
    StorageModule,
    QueueModule,
    WebhookEventsModule,
    IdentityModule,
    TenancyModule,
    DocumentsModule,
    TemplatesModule,
    RequestsModule,
    PublicSigningModule,
    EvidenceModule,
    WebhooksModule,
    UsageModule,
    PdfSigningModule,
    HealthModule,
  ],
  providers: [
    {
      provide: APP_INTERCEPTOR,
      useClass: IdempotencyInterceptor,
    },
  ],
})
export class AppModule {}
