import { loadDataKey, openSecret, sealSecret } from './secret-box';

/**
 * Champs secrets des jobs email : code OTP, lien porteur d'un jeton
 * (invitation à signer, activation de compte, réinitialisation), jeton brut.
 * Ils sont scellés (AES-256-GCM, `DATA_ENCRYPTION_KEY`) avant d'entrer dans
 * Redis, dont l'AOF est persisté sur disque : seul le worker les rouvre.
 */
export const EMAIL_JOB_SECRET_FIELDS = ['otp', 'link', 'token'] as const;

type JobData = Record<string, unknown>;

/**
 * Remplace les champs secrets par `sealed` (JSON scellé). Sans clé : refus en
 * production ; en développement, charge utile laissée en clair.
 */
export function sealEmailJobSecrets(data: JobData, env: NodeJS.ProcessEnv): JobData {
  const secrets: JobData = {};
  const rest: JobData = {};
  for (const [k, v] of Object.entries(data)) {
    if ((EMAIL_JOB_SECRET_FIELDS as readonly string[]).includes(k) && v !== undefined) {
      secrets[k] = v;
    } else {
      rest[k] = v;
    }
  }
  if (Object.keys(secrets).length === 0) return data;
  if (!env.DATA_ENCRYPTION_KEY?.trim() && env.NODE_ENV !== 'production') return data;
  const key = loadDataKey(env);
  return { ...rest, sealed: sealSecret(JSON.stringify(secrets), key) };
}

/** Inverse de `sealEmailJobSecrets` (worker) ; sans `sealed`, données inchangées. */
export function openEmailJobSecrets(data: JobData, env: NodeJS.ProcessEnv): JobData {
  if (typeof data.sealed !== 'string') return data;
  const { sealed, ...rest } = data;
  const secrets = JSON.parse(openSecret(sealed as string, loadDataKey(env))) as JobData;
  return { ...rest, ...secrets };
}
