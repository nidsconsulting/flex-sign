import { describe, expect, it } from 'vitest';
import { renderAccountEmail } from '../src/account-email';

const link = 'https://sign.test/activate?token=TOK';

describe('renderAccountEmail', () => {
  it('invitation : sujet et corps dans la langue du destinataire, avec le lien', () => {
    const fr = renderAccountEmail('member_invitation', {
      locale: 'fr',
      organizationName: 'Pilote SA',
      link,
    })!;
    expect(fr.subject).toBe('Invitation à rejoindre Pilote SA sur GoPaaS Sign');
    expect(fr.text).toContain('valable 7 jours');
    expect(fr.text).toContain(link);

    const de = renderAccountEmail('member_invitation', {
      locale: 'de',
      organizationName: 'Pilote SA',
      link,
    })!;
    expect(de.subject).toBe('Einladung zu Pilote SA auf GoPaaS Sign');
  });

  it('invitation avec lien /login : texte « compte existant »', () => {
    const r = renderAccountEmail('member_invitation', {
      locale: 'en',
      organizationName: 'Org',
      link: 'https://sign.test/login',
    })!;
    expect(r.text).toContain('existing account');
    expect(r.text).not.toContain('7 days');
  });

  it('password_reset : lien et validité 1 heure', () => {
    const r = renderAccountEmail('password_reset', {
      locale: 'es',
      link: 'https://sign.test/reset-password?token=T',
    })!;
    expect(r.subject).toBe('Restablecimiento de su contraseña');
    expect(r.text).toContain('https://sign.test/reset-password?token=T');
  });

  it('langue inconnue -> français ; autre job -> null', () => {
    expect(
      renderAccountEmail('password_reset', { locale: 'xx', link })!.subject,
    ).toBe('Réinitialisation de votre mot de passe');
    expect(renderAccountEmail('otp', {})).toBeNull();
  });
});
