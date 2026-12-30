import { ExecutionContext, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import {
  Throttle,
  ThrottlerGuard,
  ThrottlerModule,
  seconds,
} from '@nestjs/throttler';

/** Limite globale : 300 requêtes / 60 s / IP. */
export const GLOBAL_LIMIT = { limit: 300, ttl: seconds(60) };

/** Routes d'authentification sensibles : 10 requêtes / 60 s / IP (par route). */
export const AuthThrottle = () =>
  Throttle({ default: { limit: 10, ttl: seconds(60) } });

/** Portail : `otp/request` 3 / 600 s par session (clé = `:id`). */
export const OtpRequestThrottle = () =>
  Throttle({ otp: { limit: 3, ttl: seconds(600) } });

/** Portail : `otp/verify` 10 / 600 s par session. */
export const OtpVerifyThrottle = () =>
  Throttle({ otp: { limit: 10, ttl: seconds(600) } });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Clé par session (UUID normalisé en minuscules). Un identifiant qui n'est pas
 * un UUID retombe sur l'IP : pas de seau par valeur arbitraire (mémoire bornée).
 */
export function sessionTracker(req: Record<string, any>): string {
  const id = String(req.params?.id ?? '');
  return UUID_RE.test(id) ? `session:${id.toLowerCase()}` : `ip:${req.ip}`;
}

/** Le throttler `otp` ne s'applique qu'aux routes `.../otp/...` (limites par route). */
function notOtpRoute(context: ExecutionContext): boolean {
  const req = context.switchToHttp().getRequest();
  return !/\/otp\/(request|verify)$/.test(String(req.route?.path ?? ''));
}

/**
 * `THROTTLE_DISABLED=true` coupe les limites (suites de simulation) ; il est
 * ignoré en production.
 */
export function isThrottleDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.THROTTLE_DISABLED === 'true' && env.NODE_ENV !== 'production';
}

/** Stockage mémoire : une seule instance d'API. */
@Module({
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [
        GLOBAL_LIMIT,
        // Limites par session ; valeurs par défaut larges, surchargées par route.
        {
          name: 'otp',
          limit: 1_000_000,
          ttl: seconds(600),
          getTracker: sessionTracker,
          skipIf: notOtpRoute,
        },
      ],
      // IP réelle derrière les proxys : `trust proxy` est posé dans configureApp.
      getTracker: (req: Record<string, any>) => String(req.ip),
      skipIf: () => isThrottleDisabled(),
      errorMessage: 'Too many requests',
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppThrottlingModule {}
