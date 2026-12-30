import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DEV_DATA_ENCRYPTION_KEY, loadDataKey, openSecret, sealSecret } from './secret-box';

const key = randomBytes(32);

describe('sealSecret / openSecret', () => {
  it('aller-retour, format v1 et IV aléatoire', () => {
    const sealed = sealSecret('whsec_abc', key);
    expect(sealed).toMatch(/^v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    expect(sealed).not.toContain('whsec_abc');
    expect(openSecret(sealed, key)).toBe('whsec_abc');
    expect(sealSecret('whsec_abc', key)).not.toBe(sealed);
  });

  it('détecte une altération du chiffré, de l’étiquette ou de l’IV', () => {
    const sealed = sealSecret('whsec_abc', key);
    const [v, iv, tag, ct] = sealed.split(':');
    const flip = (s: string) => {
      const b = Buffer.from(s, 'base64url');
      b[0] ^= 1;
      return b.toString('base64url');
    };
    expect(() => openSecret([v, iv, tag, flip(ct)].join(':'), key)).toThrow();
    expect(() => openSecret([v, iv, flip(tag), ct].join(':'), key)).toThrow();
    expect(() => openSecret([v, flip(iv), tag, ct].join(':'), key)).toThrow();
    expect(() => openSecret(`v2:${iv}:${tag}:${ct}`, key)).toThrow();
    expect(() => openSecret('n/a', key)).toThrow();
  });

  it('refuse une mauvaise clé', () => {
    const sealed = sealSecret('whsec_abc', key);
    expect(() => openSecret(sealed, randomBytes(32))).toThrow();
  });

  it('refuse une clé qui ne fait pas 32 octets', () => {
    expect(() => sealSecret('x', randomBytes(16))).toThrow();
  });
});

describe('loadDataKey', () => {
  it('lit 32 octets en base64', () => {
    const raw = randomBytes(32);
    expect(loadDataKey({ DATA_ENCRYPTION_KEY: raw.toString('base64') }).equals(raw)).toBe(true);
  });

  it('refuse absente, mal formée ou de mauvaise longueur', () => {
    expect(() => loadDataKey({})).toThrow('DATA_ENCRYPTION_KEY_MISSING');
    expect(() => loadDataKey({ DATA_ENCRYPTION_KEY: '  ' })).toThrow('DATA_ENCRYPTION_KEY_MISSING');
    expect(() => loadDataKey({ DATA_ENCRYPTION_KEY: 'pas-du-base64!' })).toThrow(
      'DATA_ENCRYPTION_KEY_INVALID',
    );
    expect(() =>
      loadDataKey({ DATA_ENCRYPTION_KEY: randomBytes(16).toString('base64') }),
    ).toThrow('DATA_ENCRYPTION_KEY_INVALID');
  });

  it('refuse la clé de développement en production', () => {
    expect(loadDataKey({ DATA_ENCRYPTION_KEY: DEV_DATA_ENCRYPTION_KEY })).toHaveLength(32);
    expect(() =>
      loadDataKey({ NODE_ENV: 'production', DATA_ENCRYPTION_KEY: DEV_DATA_ENCRYPTION_KEY }),
    ).toThrow('DATA_ENCRYPTION_KEY_DEV');
  });
});
