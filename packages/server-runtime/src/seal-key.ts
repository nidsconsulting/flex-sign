import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto';

export interface SealKey {
  privatePem: string;
  publicPem: string;
  kid: string;
}

/**
 * Empreinte SHA-256 (DER SPKI) de la clé publique correspondant à la clé privée
 * de développement publiée dans `.env.example`. Refusée en production.
 */
export const DEV_SEAL_PUBLIC_KEY_SHA256 =
  'fc8451807b4d1f2137610c0cc8c9d5900b9bd36f5946c2cffa1e82c5c65b55b2';

let ephemeral: { privatePem: string; publicPem: string } | null = null;

function ephemeralPair(): { privatePem: string; publicPem: string } {
  if (!ephemeral) {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    ephemeral = {
      privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    };
  }
  return ephemeral;
}

/** Source unique de la clé de scellement Ed25519 (API et worker). */
export function resolveSealKey(env: NodeJS.ProcessEnv): SealKey {
  const production = env.NODE_ENV === 'production';
  const raw = env.PLATFORM_ED25519_PRIVATE_KEY?.trim();

  if (!raw) {
    if (production) throw new Error('SEAL_KEY_MISSING');
    return { ...ephemeralPair(), kid: env.PLATFORM_SEAL_KID || 'dev-local' };
  }

  const privatePem = raw.replace(/\\n/g, '\n');
  const publicKey = createPublicKey(privatePem);
  if (production) {
    const fingerprint = createHash('sha256')
      .update(publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex');
    if (fingerprint === DEV_SEAL_PUBLIC_KEY_SHA256) throw new Error('SEAL_KEY_DEV');
  }
  return {
    privatePem,
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    kid: env.PLATFORM_SEAL_KID || 'dev-local',
  };
}
