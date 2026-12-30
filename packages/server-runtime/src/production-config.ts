import { decodeDataKey, DEV_DATA_ENCRYPTION_KEY } from './secret-box';

export type ServiceName = 'api' | 'worker';

export class ProductionConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`Invalid production configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ProductionConfigError';
    this.problems = problems;
  }
}

const COMMON_REQUIRED = [
  'DATABASE_URL',
  'REDIS_URL',
  'S3_ENDPOINT',
  'S3_REGION',
  'S3_BUCKET',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'PLATFORM_ED25519_PRIVATE_KEY',
  'PLATFORM_SEAL_KID',
  'DATA_ENCRYPTION_KEY',
] as const;

const SERVICE_REQUIRED: Record<ServiceName, readonly string[]> = {
  api: ['CORS_ORIGIN', 'PUBLIC_BASE_URL', 'TRUST_PROXY_HOPS'],
  worker: [
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_USER',
    'SMTP_PASSWORD',
    'SMTP_FROM',
    'PUBLIC_PORTAL_BASE_URL',
  ],
};

const HTTPS_VARS = ['CORS_ORIGIN', 'PUBLIC_BASE_URL', 'PUBLIC_PORTAL_BASE_URL'] as const;
const DEV_SEAL_KIDS = ['dev-local', 'dev'];
const APP_DB_ROLE = 'gopaas_sign_app';

function isDevValue(value: string): boolean {
  return value === 'test' || value === 'change_me_in_prod' || value.startsWith('change-me');
}

const DEV_DB_PASSWORDS = ['gopaas_sign', 'gopaas_sign_app_dev'];

function dbCredentials(url: string): { user: string; password: string } | null {
  try {
    const u = new URL(url);
    return { user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
  } catch {
    return null;
  }
}

export function assertProductionEnv(env: NodeJS.ProcessEnv, service: ServiceName): void {
  if (env.NODE_ENV !== 'production') return;

  const problems: string[] = [];
  const required = [...COMMON_REQUIRED, ...SERVICE_REQUIRED[service]];

  for (const name of required) {
    const value = env[name];
    if (value === undefined || value.trim() === '') {
      problems.push(`missing:${name}`);
    } else if (isDevValue(value.trim())) {
      problems.push(`dev-value:${name}`);
    }
  }

  const dbUrl = env.DATABASE_URL?.trim();
  if (dbUrl) {
    const creds = dbCredentials(dbUrl);
    if (creds?.user !== APP_DB_ROLE) problems.push('db-role:DATABASE_URL');
    if (creds && (isDevValue(creds.password) || DEV_DB_PASSWORDS.includes(creds.password))) {
      problems.push('dev-value:DATABASE_URL');
    }
  }

  const hops = env.TRUST_PROXY_HOPS?.trim();
  if (service === 'api' && hops && parseTrustProxyHops(hops) === null) {
    problems.push('invalid:TRUST_PROXY_HOPS');
  }

  const kid = env.PLATFORM_SEAL_KID?.trim();
  if (kid && DEV_SEAL_KIDS.includes(kid)) problems.push('dev-value:PLATFORM_SEAL_KID');

  const dataKey = env.DATA_ENCRYPTION_KEY?.trim();
  if (dataKey && !isDevValue(dataKey)) {
    if (dataKey === DEV_DATA_ENCRYPTION_KEY) problems.push('dev-value:DATA_ENCRYPTION_KEY');
    else if (!decodeDataKey(dataKey)) problems.push('invalid:DATA_ENCRYPTION_KEY');
  }

  for (const name of HTTPS_VARS) {
    const value = env[name]?.trim();
    if (!value) continue;
    // CORS_ORIGIN may be a comma-separated list.
    const parts = name === 'CORS_ORIGIN' ? value.split(',').map((v) => v.trim()) : [value];
    if (parts.some((p) => !p.startsWith('https://'))) problems.push(`not-https:${name}`);
  }

  if (problems.length > 0) throw new ProductionConfigError(problems);
}

/**
 * Nombre de proxys de confiance devant l'API : entier positif ou nul
 * (chiffres seulement). `null` si la valeur est invalide.
 */
export function parseTrustProxyHops(value: string): number | null {
  const v = value.trim();
  return /^\d+$/.test(v) ? Number(v) : null;
}

export function isSignupEnabled(env: NodeJS.ProcessEnv): boolean {
  const flag = env.SIGNUP_ENABLED?.trim().toLowerCase();
  if (flag === 'true') return true;
  if (flag === 'false') return false;
  return env.NODE_ENV !== 'production';
}
