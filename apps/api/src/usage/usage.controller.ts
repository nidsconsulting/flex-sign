import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  OrgContext,
  OrgContextPayload,
} from '../common/decorators/org-context.decorator';
import { CombinedAuthGuard } from '../common/guards/combined-auth.guard';
import { UsageService } from './usage.service';

@ApiTags('usage')
@Controller('usage')
@UseGuards(CombinedAuthGuard)
export class UsageController {
  constructor(private readonly usage: UsageService) {}

  @Get()
  get(@OrgContext() org: OrgContextPayload) {
    return this.usage.getUsage(org.organizationId);
  }
}
