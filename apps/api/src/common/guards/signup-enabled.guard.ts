import {
  CanActivate,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { isSignupEnabled } from '@gopaas-sign/server-runtime';

/**
 * Ferme les routes de création de compte / d'organisation en libre-service
 * lorsque l'inscription est désactivée (défaut en production).
 */
@Injectable()
export class SignupEnabledGuard implements CanActivate {
  canActivate(): boolean {
    if (!isSignupEnabled(process.env)) {
      throw new ForbiddenException({
        code: 'SIGNUP_DISABLED',
        message: 'Signup is disabled on this instance',
      });
    }
    return true;
  }
}
