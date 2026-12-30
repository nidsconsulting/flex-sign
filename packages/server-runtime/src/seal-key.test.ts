import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { resolveSealKey } from './seal-key';

function generatePem(): string {
  return generateKeyPairSync('ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();
}

// Clé de développement publiée dans .env.example.
const DEV_PEM =
  '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIO5UznAGb1RLLFcHrg63wc+ud7Ecnb3uZvqXXj0m4BmL\n-----END PRIVATE KEY-----';

describe('resolveSealKey', () => {
  it('lit une clé avec des \n littéraux et avec de vrais retours à la ligne de la même façon', () => {
    const pem = generatePem();
    const a = resolveSealKey({
      NODE_ENV: 'production',
      PLATFORM_ED25519_PRIVATE_KEY: pem.replace(/\n/g, '\\n'),
      PLATFORM_SEAL_KID: 'seal-1',
    });
    const b = resolveSealKey({
      NODE_ENV: 'production',
      PLATFORM_ED25519_PRIVATE_KEY: pem,
      PLATFORM_SEAL_KID: 'seal-1',
    });
    expect(a.publicPem).toBe(b.publicPem);
    expect(a.kid).toBe('seal-1');
  });

  it('refuse l’absence de clé en production', () => {
    expect(() => resolveSealKey({ NODE_ENV: 'production' })).toThrow('SEAL_KEY_MISSING');
  });

  it('refuse la clé de .env.example en production', () => {
    expect(() =>
      resolveSealKey({
        NODE_ENV: 'production',
        PLATFORM_ED25519_PRIVATE_KEY: DEV_PEM.replace(/\n/g, '\\n'),
        PLATFORM_SEAL_KID: 'seal-1',
      }),
    ).toThrow('SEAL_KEY_DEV');
  });

  it('accepte la clé de développement hors production', () => {
    const key = resolveSealKey({ PLATFORM_ED25519_PRIVATE_KEY: DEV_PEM });
    expect(key.publicPem).toContain('BEGIN PUBLIC KEY');
    expect(key.kid).toBe('dev-local');
  });

  it('génère une clé éphémère stable pour le processus hors production', () => {
    const a = resolveSealKey({});
    expect(a.kid).toBe('dev-local');
    expect(resolveSealKey({}).publicPem).toBe(a.publicPem);
  });
});
