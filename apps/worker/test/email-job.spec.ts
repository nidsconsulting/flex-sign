import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Job } from 'bullmq';
import { DEV_DATA_ENCRYPTION_KEY, sealEmailJobSecrets } from '@gopaas-sign/server-runtime';

const sent: Array<{ to: string; subject: string; text: string }> = [];
vi.mock('nodemailer', () => ({
  createTransport: () => ({
    sendMail: async (m: { to: string; subject: string; text: string }) => {
      sent.push(m);
    },
  }),
}));

import { processEmailJob, EmailJobName } from '../src/processors/email.processor';

process.env.DATA_ENCRYPTION_KEY = DEV_DATA_ENCRYPTION_KEY;

function job(name: EmailJobName, data: Record<string, unknown>) {
  return { name, data, id: 'j1' } as unknown as Job<Record<string, unknown>, void, EmailJobName>;
}

beforeEach(() => {
  sent.length = 0;
});

const LINK = 'https://sign.test/sign/TOKEN43';
const signer = (locale: string) => ({
  email: 'bob@x.test',
  name: 'Bob',
  locale,
  organizationName: 'Pilote SA',
  documentTitle: 'devis-42.pdf',
  message: 'Merci de signer avant vendredi.',
  link: LINK,
});

describe('emails signataire traduits (I5)', () => {
  it('invitation fr : catalogue, organisation, document, message, lien', async () => {
    await processEmailJob(job('invitation', sealEmailJobSecrets(signer('fr'), process.env)));
    expect(sent[0].subject).toBe('Vous êtes invité à signer un document');
    expect(sent[0].text).toContain('Bonjour Bob');
    expect(sent[0].text).toContain('Pilote SA vous demande de signer le document « devis-42.pdf ».');
    expect(sent[0].text).toContain("Message de l'expéditeur :");
    expect(sent[0].text).toContain('Merci de signer avant vendredi.');
    expect(sent[0].text).toContain(LINK);
    expect(sent[0].text).toContain('Cet e-mail a été envoyé par GoPaaS Sign.');
  });

  it('invitation de : autre langue', async () => {
    await processEmailJob(job('invitation', signer('de')));
    expect(sent[0].subject).toBe('Sie sind eingeladen, ein Dokument zu unterschreiben');
    expect(sent[0].text).toContain('Pilote SA bittet Sie, das Dokument „devis-42.pdf“ zu unterschreiben.');
    expect(sent[0].text).toContain('Nachricht des Absenders:');
    expect(sent[0].text).toContain(LINK);
  });

  it('relance fr et it, avec le lien', async () => {
    await processEmailJob(job('remind', signer('fr')));
    expect(sent[0].subject).toBe('Rappel : signature en attente');
    expect(sent[0].text).toContain('Bonjour Bob, une signature est encore en attente de votre part.');
    expect(sent[0].text).toContain(LINK);
    await processEmailJob(job('remind', { ...signer('it'), message: null, documentTitle: null }));
    expect(sent[1].subject).toBe('Promemoria: firma in attesa');
    expect(sent[1].text).toContain('Pilote SA ti chiede di firmare un documento.');
    expect(sent[1].text).not.toContain('Messaggio del mittente');
  });

  it('OTP fr et en ; langue inconnue -> fr', async () => {
    await processEmailJob(job('otp', { email: 'a@x.test', otp: '123456', locale: 'fr' }));
    expect(sent[0].subject).toBe('Votre code de vérification');
    expect(sent[0].text).toContain('Votre code est 123456. Il expire dans 10 minutes.');
    await processEmailJob(job('otp', { email: 'a@x.test', otp: '123456', locale: 'en-GB' }));
    expect(sent[1].subject).toBe('Your verification code');
    await processEmailJob(job('otp', { email: 'a@x.test', otp: '123456', locale: 'xx' }));
    expect(sent[2].subject).toBe('Votre code de vérification');
  });
});

describe('job email scellé (secrets hors de Redis)', () => {
  it('OTP scellé : rouvert par le worker et présent dans le message', async () => {
    const data = sealEmailJobSecrets(
      { email: 'a@x.test', otp: '482913', locale: 'fr' },
      process.env,
    );
    expect(JSON.stringify(data)).not.toContain('482913');
    await processEmailJob(job('otp', data));
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('a@x.test');
    expect(sent[0].text).toContain('482913');
  });
});
