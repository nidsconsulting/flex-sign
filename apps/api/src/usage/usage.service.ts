import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class UsageService {
  constructor(private readonly prisma: PrismaService) {}

  async getUsage(organizationId: string) {
    const periodStart = new Date();
    periodStart.setUTCDate(1);
    periodStart.setUTCHours(0, 0, 0, 0);

    const records = await this.prisma.withOrganization(organizationId, (tx) =>
      tx.usageRecord.findMany({
        where: { organizationId, periodStart },
      }),
    );

    const byMetric = Object.fromEntries(
      records.map((r) => [r.metric, r.quantity]),
    );

    return {
      period_start: periodStart.toISOString(),
      metrics: {
        signature_requests: byMetric.signature_requests ?? 0,
        documents_uploaded: byMetric.documents_uploaded ?? 0,
        emails_sent: byMetric.emails_sent ?? 0,
        ...byMetric,
      },
    };
  }

  async increment(
    organizationId: string,
    metric: string,
    quantity = 1,
  ): Promise<void> {
    const periodStart = new Date();
    periodStart.setUTCDate(1);
    periodStart.setUTCHours(0, 0, 0, 0);

    await this.prisma.withOrganization(organizationId, (tx) =>
      tx.usageRecord.upsert({
        where: {
          organizationId_metric_periodStart: {
            organizationId,
            metric,
            periodStart,
          },
        },
        create: { organizationId, metric, periodStart, quantity },
        update: { quantity: { increment: quantity } },
      }),
    );
  }
}
