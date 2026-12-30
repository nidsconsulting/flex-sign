import { generateKeyPairSync, verify } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { EvidencePublicController } from '../src/evidence/evidence.controller';

describe('GET /evidence/public-key', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('renvoie le kid et une clé publique qui vérifie une signature de la clé privée configurée', () => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    process.env.PLATFORM_ED25519_PRIVATE_KEY = pem.replace(/\n/g, '\\n');
    process.env.PLATFORM_SEAL_KID = 'seal-test';

    const res = new EvidencePublicController().publicKey();
    expect(res.kid).toBe('seal-test');
    expect(res.alg).toBe('Ed25519');

    const { sign } = require('node:crypto') as typeof import('node:crypto');
    const msg = Buffer.from('manifest');
    const sig = sign(null, msg, pem);
    expect(verify(null, msg, res.public_key_pem, sig)).toBe(true);
  });
});
