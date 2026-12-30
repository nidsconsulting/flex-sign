import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiKeyAuthGuard } from './api-key-auth.guard';
import { SessionAuthGuard } from './session-auth.guard';

/**
 * Accepts either session cookie or API key.
 */
@Injectable()
export class CombinedAuthGuard implements CanActivate {
  constructor(
    // La politique MFA est appliquée par SessionAuthGuard ; les clés API n'y sont pas soumises.
    @Inject(SessionAuthGuard) private readonly sessionGuard: SessionAuthGuard,
    @Inject(ApiKeyAuthGuard) private readonly apiKeyGuard: ApiKeyAuthGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      cookies?: Record<string, string>;
      headers: Record<string, string | string[] | undefined>;
    }>();
    const hasSession =
      Boolean(request.cookies?.session) ||
      Boolean(request.headers['x-session-token']);
    const auth = request.headers.authorization;
    const hasApiKey =
      (typeof auth === 'string' && auth.startsWith('Bearer gsk_')) ||
      (typeof request.headers['x-api-key'] === 'string' &&
        request.headers['x-api-key'].startsWith('gsk_'));

    try {
      if (hasApiKey) {
        return await this.apiKeyGuard.canActivate(context);
      }
      if (hasSession) {
        return await this.sessionGuard.canActivate(context);
      }
    } catch (err) {
      if (err instanceof UnauthorizedException) {
        throw err;
      }
      throw err;
    }

    throw new UnauthorizedException({
      code: 'UNAUTHORIZED',
      message: 'Authentication required',
    });
  }
}
