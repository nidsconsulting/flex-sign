import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Chiffrement au repos de petits secrets applicatifs (secrets de webhook,
 * secrets TOTP) : AES-256-GCM, clé `DATA_ENCRYPTION_KEY` (32 octets, base64).
 * Format : `v1:<iv b64url>:<tag b64url>:<chiffré b64url>`.
 */

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

/**
 * Clé de développement publiée dans `.env.example`. Refusée en production
 * (assertProductionEnv et loadDataKey).
 */
export const DEV_DATA_ENCRYPTION_KEY = 'G12RFHoG3QOe8ioOvb2EDepakQOM/auOaekIhWpGwd0=';

function assertKey(key: Buffer): void {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
    throw new Error('DATA_ENCRYPTION_KEY_INVALID');
  }
}

export function sealSecret(plain: string, key: Buffer): string {
  assertKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, ...[iv, tag, ciphertext].map((b) => b.toString('base64url'))].join(':');
}

/** Déchiffre un secret scellé ; lève sur clé incorrecte ou données altérées. */
export function openSecret(sealed: string, key: Buffer): string {
  assertKey(key);
  const parts = sealed.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION) throw new Error('SECRET_BOX_FORMAT');
  const [, ivB64, tagB64, ctB64] = parts;
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const ciphertext = Buffer.from(ctB64, 'base64url');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error('SECRET_BOX_FORMAT');
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('SECRET_BOX_AUTH');
  }
}

/** Décode une clé base64 de 32 octets ; `null` si mal formée. */
export function decodeDataKey(raw: string): Buffer | null {
  const value = raw.trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const key = Buffer.from(value, 'base64');
  if (key.length !== KEY_BYTES || key.toString('base64') !== value) return null;
  return key;
}

/** Lit `DATA_ENCRYPTION_KEY` (32 octets en base64). */
export function loadDataKey(env: NodeJS.ProcessEnv): Buffer {
  const raw = env.DATA_ENCRYPTION_KEY?.trim();
  if (!raw) throw new Error('DATA_ENCRYPTION_KEY_MISSING');
  const key = decodeDataKey(raw);
  if (!key) throw new Error('DATA_ENCRYPTION_KEY_INVALID');
  if (env.NODE_ENV === 'production' && raw === DEV_DATA_ENCRYPTION_KEY) {
    throw new Error('DATA_ENCRYPTION_KEY_DEV');
  }
  return key;
}
