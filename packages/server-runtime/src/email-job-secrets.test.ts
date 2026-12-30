import { describe, expect, it } from 'vitest';
import { DEV_DATA_ENCRYPTION_KEY } from './secret-box';
import { openEmailJobSecrets, sealEmailJobSecrets } from './email-job-secrets';

const env = { DATA_ENCRYPTION_KEY: DEV_DATA_ENCRYPTION_KEY } as NodeJS.ProcessEnv;

describe('secrets des jobs email (Redis)', () => {
  it('OTP et lien scellés : rien en clair dans la charge utile', () => {
    const data = { email: 'a@x.test', otp: '123456', link: 'https://s/sign/tok_abc', locale: 'fr' };
    const sealed = sealEmailJobSecrets(data, env);
    const raw = JSON.stringify(sealed);
    expect(raw).not.toContain('123456');
    expect(raw).not.toContain('tok_abc');
    expect(sealed).toMatchObject({ email: 'a@x.test', locale: 'fr' });
    expect(sealed.sealed).toMatch(/^v1:/);
    expect(openEmailJobSecrets(sealed, env)).toEqual(data);
  });

  it('sans champ secret : inchangé', () => {
    const data = { email: 'a@x.test', requestId: 'r' };
    expect(sealEmailJobSecrets(data, env)).toEqual(data);
    expect(openEmailJobSecrets(data, env)).toEqual(data);
  });

  it('hors production sans clé : en clair (développement) ; en production : refus', () => {
    const data = { otp: '123456' };
    expect(sealEmailJobSecrets(data, {} as NodeJS.ProcessEnv)).toEqual(data);
    expect(() =>
      sealEmailJobSecrets(data, { NODE_ENV: 'production' } as NodeJS.ProcessEnv),
    ).toThrow('DATA_ENCRYPTION_KEY_MISSING');
  });
});
