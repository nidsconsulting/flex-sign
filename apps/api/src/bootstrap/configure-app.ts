import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { parseTrustProxyHops } from '@gopaas-sign/server-runtime';
import { GlobalExceptionFilter } from '../common/filters/global-exception.filter';

/**
 * Liste des origines CORS autorisées. En production, aucun repli permissif :
 * une liste vide refuse toute origine croisée.
 */
export function resolveCorsOrigin(env: NodeJS.ProcessEnv): string[] | boolean {
  const list = (env.CORS_ORIGIN ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.length > 0) return list;
  return env.NODE_ENV === 'production' ? false : true;
}

/** Configuration HTTP partagée entre `main.ts` et les tests. */
export function configureApp(app: INestApplication, env: NodeJS.ProcessEnv = process.env): void {
  // Production : proxy du serveur -> gateway -> API, soit TRUST_PROXY_HOPS=2.
  // Valeur invalide : refus au démarrage (un repli silencieux fausserait les
  // adresses IP vues par la limitation de débit et les journaux).
  const raw = env.TRUST_PROXY_HOPS?.trim();
  const hops = raw ? parseTrustProxyHops(raw) : 0;
  if (hops === null) {
    throw new Error(`invalid:TRUST_PROXY_HOPS (${raw}) : entier positif ou nul attendu`);
  }
  (app as NestExpressApplication).set('trust proxy', hops);

  app.setGlobalPrefix('api/v1');
  app.use(cookieParser());
  app.enableCors({
    origin: resolveCorsOrigin(env),
    credentials: true,
  });
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(new GlobalExceptionFilter());
}

/** Validation globale des corps de requête (DTO class-validator). */
export function createValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: true },
  });
}
