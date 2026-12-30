import { describe, expect, it } from 'vitest';
import { buildSmtpOptions } from '../src/smtp-options';

describe('buildSmtpOptions', () => {
  it('port 465 : TLS implicite (secure: true)', () => {
    const o = buildSmtpOptions({ SMTP_HOST: 'ssl0.ovh.net', SMTP_PORT: '465' });
    expect(o).toMatchObject({ host: 'ssl0.ovh.net', port: 465, secure: true });
    expect(o.requireTLS).toBe(false);
  });

  it('SMTP_SECURE=true : secure même hors port 465', () => {
    const o = buildSmtpOptions({ SMTP_PORT: '2465', SMTP_SECURE: 'true' });
    expect(o.secure).toBe(true);
  });

  it('port 587 en production : STARTTLS obligatoire', () => {
    const o = buildSmtpOptions({
      NODE_ENV: 'production',
      SMTP_HOST: 'ssl0.ovh.net',
      SMTP_PORT: '587',
    });
    expect(o.secure).toBe(false);
    expect(o.requireTLS).toBe(true);
  });

  it('sans utilisateur : pas d\'auth', () => {
    expect(buildSmtpOptions({ SMTP_PASSWORD: 'x' }).auth).toBeUndefined();
    expect(buildSmtpOptions({ SMTP_USER: 'u' }).auth).toBeUndefined();
  });

  it('avec utilisateur et mot de passe : auth', () => {
    const o = buildSmtpOptions({ SMTP_USER: 'u', SMTP_PASSWORD: 'p' });
    expect(o.auth).toEqual({ user: 'u', pass: 'p' });
  });

  it('valeurs locales Mailpit inchangées', () => {
    expect(buildSmtpOptions({})).toEqual({
      host: 'localhost',
      port: 1025,
      secure: false,
      requireTLS: false,
      auth: undefined,
    });
  });
});
