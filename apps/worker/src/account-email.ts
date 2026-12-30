import { createRequire } from 'node:module';

const SUPPORTED = ['fr', 'en', 'de', 'pt', 'it', 'es', 'el'];
const nodeRequire = createRequire(__filename);
const cache = new Map<string, Record<string, string>>();

function catalog(locale: unknown): Record<string, string> {
  const raw = String(locale ?? '').trim().toLowerCase().replace('_', '-');
  const primary = raw.split('-')[0] ?? '';
  const lang = SUPPORTED.includes(primary) ? primary : 'fr';
  let c = cache.get(lang);
  if (!c) {
    // Les catalogues JSON sont la source unique (packages/i18n), comme pour la console.
    c = nodeRequire(`@gopaas-sign/i18n/locales/${lang}/emails.json`) as Record<string, string>;
    cache.set(lang, c);
  }
  return c;
}

function fill(template: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce(
    (acc, [k, v]) => acc.split(`{${k}}`).join(v),
    template,
  );
}

/**
 * Emails de compte (invitation de membre, réinitialisation du mot de passe),
 * rendus dans la langue de l'utilisateur. Retourne null pour les autres jobs.
 */
export function renderAccountEmail(
  jobName: string,
  data: Record<string, unknown>,
): { subject: string; text: string } | null {
  const c = catalog(data.locale);
  const link = String(data.link ?? '');

  if (jobName === 'member_invitation') {
    const organization = String(data.organizationName ?? '');
    // Sans jeton d'activation, le lien pointe vers la page de connexion.
    const activation = link.includes('/activate?');
    const body = activation
      ? c['member_invitation.body_activate']
      : c['member_invitation.body_existing'];
    return {
      subject: fill(c['member_invitation.subject']!, { organization }),
      text: `${fill(body!, { organization })}\n\n${link}\n`,
    };
  }
  if (jobName === 'password_reset') {
    return {
      subject: c['password_reset.subject']!,
      text: `${c['password_reset.body']}\n\n${link}\n\n${c['password_reset.ignore']}\n`,
    };
  }
  return null;
}

/** Durée de validité du code OTP (PublicSigningService.requestOtp). */
const OTP_MINUTES = '10';

/**
 * Emails du signataire (invitation, relance, code OTP), rendus par les
 * catalogues `emails` dans la langue du destinataire (repli fr), avec le
 * contexte : organisation, document, message de l'expéditeur, lien.
 * Retourne null pour les autres jobs.
 */
export function renderSignerEmail(
  jobName: string,
  data: Record<string, unknown>,
): { subject: string; text: string } | null {
  const c = catalog(data.locale);
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');
  const footer = c['footer.legal']!;

  if (jobName === 'otp') {
    const body = fill(c['otp.body']!, { code: str(data.otp), minutes: OTP_MINUTES });
    return { subject: c['otp.subject']!, text: `${body}\n\n${footer}\n` };
  }
  if (jobName !== 'invitation' && jobName !== 'remind') return null;

  const name = str(data.name);
  const organization = str(data.organizationName) || 'GoPaaS Sign';
  const document = str(data.documentTitle);
  const message = str(data.message);
  const link = str(data.link);
  const prefix = jobName === 'invitation' ? 'invite' : 'remind';
  const parts = [
    fill(c[`${prefix}.body`]!, { name }),
    document
      ? fill(c['signer.context']!, { organization, document })
      : fill(c['signer.context_generic']!, { organization }),
  ];
  if (message) parts.push(`${c['signer.message']}\n${message}`);
  if (link) parts.push(`${c['invite.cta']}\n${link}`);
  parts.push(footer);
  return { subject: c[`${prefix}.subject`]!, text: `${parts.join('\n\n')}\n` };
}
