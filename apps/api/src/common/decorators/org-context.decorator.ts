import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface OrgContextPayload {
  organizationId: string;
  userId?: string;
  apiCredentialId?: string;
  scopes?: string[];
  role?: string;
  /** Session courante (authentification par cookie / x-session-token uniquement). */
  sessionId?: string;
}

export const OrgContext = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): OrgContextPayload => {
    const request = ctx.switchToHttp().getRequest<{ org?: OrgContextPayload }>();
    if (!request.org?.organizationId) {
      throw new Error('Organization context missing');
    }
    return request.org;
  },
);
