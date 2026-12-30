import { describe, expect, it } from 'vitest';
import {
  assertProductionEnv,
  isSignupEnabled,
  ProductionConfigError,
  type ServiceName,
} from './production-config';
import { DEV_DATA_ENCRYPTION_KEY } from './secret-box';

function validProdEnv(service: ServiceName): NodeJS.ProcessEnv {
  const common: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://gopaas_sign_app:s3cret@db:5432/gopaas_sign',
    REDIS_URL: 'redis://redis:6379',
    S3_ENDPOINT: 'https://s3.example.com',
    S3_REGION: 'eu-west-1',
    S3_BUCKET: 'gopaas-sign',
    S3_ACCESS_KEY_ID: 'AKIA123',
    S3_SECRET_ACCESS_KEY: 'secret123',
    PLATFORM_ED25519_PRIVATE_KEY: 'pem',
    PLATFORM_SEAL_KID: 'prod-2026',
    DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  };
  if (service === 'api') {
    return {
      ...common,
      CORS_ORIGIN: 'https://sign.example.com',
      PUBLIC_BASE_URL: 'https://sign.example.com',
      TRUST_PROXY_HOPS: '1',
    };
  }
  return {
    ...common,
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '587',
    SMTP_USER: 'user',
    SMTP_PASSWORD: 'pw',
    SMTP_FROM: 'noreply@example.com',
    PUBLIC_PORTAL_BASE_URL: 'https://sign.example.com',
  };
}

function problemsOf(env: NodeJS.ProcessEnv, service: ServiceName): string[] {
  try {
    assertProductionEnv(env, service);
  } catch (e) {
    expect(e).toBeInstanceOf(ProductionConfigError);
    return (e as ProductionConfigError).problems;
  }
  throw new Error('no throw');
}

describe('assertProductionEnv', () => {
  it('ignore les environnements hors production', () => {
    expect(() => assertProductionEnv({ NODE_ENV: 'development' }, 'api')).not.toThrow();
  });
  it('liste toutes les variables manquantes en une fois', () => {
    expect(problemsOf({ NODE_ENV: 'production' }, 'worker')).toEqual(
      expect.arrayContaining(['missing:DATABASE_URL', 'missing:SMTP_HOST', 'missing:PUBLIC_PORTAL_BASE_URL']),
    );
    expect(problemsOf({ NODE_ENV: 'production' }, 'api')).toEqual(
      expect.arrayContaining(['missing:CORS_ORIGIN', 'missing:PUBLIC_BASE_URL', 'missing:TRUST_PROXY_HOPS']),
    );
  });
  it('refuse les valeurs de développement', () => {
    const p = problemsOf(
      { ...validProdEnv('api'), S3_ACCESS_KEY_ID: 'test', PLATFORM_SEAL_KID: 'dev-local', S3_SECRET_ACCESS_KEY: 'change-me-x' },
      'api',
    );
    expect(p).toEqual(
      expect.arrayContaining(['dev-value:S3_ACCESS_KEY_ID', 'dev-value:PLATFORM_SEAL_KID', 'dev-value:S3_SECRET_ACCESS_KEY']),
    );
  });
  it('refuse le rôle propriétaire', () => {
    const p = problemsOf(
      { ...validProdEnv('api'), DATABASE_URL: 'postgresql://gopaas_sign:x@db/gopaas_sign' },
      'api',
    );
    expect(p).toContain('db-role:DATABASE_URL');
  });
  it('refuse un mot de passe de base de développement', () => {
    for (const pw of ['change_me_in_prod', 'change-me', 'gopaas_sign', 'gopaas_sign_app_dev', 'test']) {
      const p = problemsOf(
        { ...validProdEnv('api'), DATABASE_URL: `postgresql://gopaas_sign_app:${pw}@db:5432/gopaas_sign` },
        'api',
      );
      expect(p).toContain('dev-value:DATABASE_URL');
    }
  });
  it('exige https pour les URL publiques', () => {
    expect(problemsOf({ ...validProdEnv('api'), CORS_ORIGIN: 'http://sign.example.com' }, 'api')).toContain(
      'not-https:CORS_ORIGIN',
    );
    expect(problemsOf({ ...validProdEnv('api'), PUBLIC_BASE_URL: 'http://sign.example.com' }, 'api')).toContain(
      'not-https:PUBLIC_BASE_URL',
    );
    expect(
      problemsOf({ ...validProdEnv('worker'), PUBLIC_PORTAL_BASE_URL: 'http://x' }, 'worker'),
    ).toContain('not-https:PUBLIC_PORTAL_BASE_URL');
  });
  it('exige DATA_ENCRYPTION_KEY pour l’API et le worker', () => {
    for (const service of ['api', 'worker'] as const) {
      const env = validProdEnv(service);
      delete env.DATA_ENCRYPTION_KEY;
      expect(problemsOf(env, service)).toContain('missing:DATA_ENCRYPTION_KEY');
    }
  });
  it('refuse la clé de données de développement ou mal formée', () => {
    for (const service of ['api', 'worker'] as const) {
      expect(
        problemsOf({ ...validProdEnv(service), DATA_ENCRYPTION_KEY: DEV_DATA_ENCRYPTION_KEY }, service),
      ).toContain('dev-value:DATA_ENCRYPTION_KEY');
      expect(
        problemsOf({ ...validProdEnv(service), DATA_ENCRYPTION_KEY: 'trop-court' }, service),
      ).toContain('invalid:DATA_ENCRYPTION_KEY');
    }
  });
  it('TRUST_PROXY_HOPS : entier positif ou nul', () => {
    for (const bad of ['-1', '1.5', 'deux', '2 hops', '1e1']) {
      expect(problemsOf({ ...validProdEnv('api'), TRUST_PROXY_HOPS: bad }, 'api')).toContain(
        'invalid:TRUST_PROXY_HOPS',
      );
    }
    for (const ok of ['0', '2', ' 2 ']) {
      expect(() =>
        assertProductionEnv({ ...validProdEnv('api'), TRUST_PROXY_HOPS: ok }, 'api'),
      ).not.toThrow();
    }
  });
  it('accepte un environnement complet valide', () => {
    expect(() => assertProductionEnv(validProdEnv('api'), 'api')).not.toThrow();
    expect(() => assertProductionEnv(validProdEnv('worker'), 'worker')).not.toThrow();
  });
});

describe('isSignupEnabled', () => {
  it('faux par défaut en production, vrai sinon, surchargé par SIGNUP_ENABLED', () => {
    expect(isSignupEnabled({ NODE_ENV: 'production' })).toBe(false);
    expect(isSignupEnabled({ NODE_ENV: 'development' })).toBe(true);
    expect(isSignupEnabled({ NODE_ENV: 'production', SIGNUP_ENABLED: 'true' })).toBe(true);
    expect(isSignupEnabled({ NODE_ENV: 'development', SIGNUP_ENABLED: 'false' })).toBe(false);
  });
});
