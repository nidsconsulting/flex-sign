import { Job } from 'bullmq';
import { createTransport } from 'nodemailer';
import { openEmailJobSecrets } from '@gopaas-sign/server-runtime';
import { renderAccountEmail, renderSignerEmail } from '../account-email';
import { buildSmtpOptions } from '../smtp-options';

export type EmailJobName =
  | 'invitation'
  | 'otp'
  | 'remind'
  | 'completed'
  | 'member_invitation'
  | 'password_reset';

function transporter() {
  return createTransport({ ...buildSmtpOptions(process.env) });
}

/**
 * SMTP delivery via Mailpit locally / SES-compatible SMTP in prod.
 * Never logs OTP or raw invitation tokens.
 */
export async function processEmailJob(
  rawJob: Job<Record<string, unknown>, void, EmailJobName>,
): Promise<void> {
  // Secrets (OTP, liens à jeton) scellés par l'API avant Redis : rouverts ici seulement.
  const job = { name: rawJob.name, data: openEmailJobSecrets(rawJob.data, process.env) };
  const from = process.env.SMTP_FROM ?? 'noreply@sign.gopaas.local';
  const email = String(job.data.email ?? '');
  const portalBase =
    process.env.PUBLIC_PORTAL_BASE_URL ?? 'http://localhost:5173/sign';

  let subject = `[GoPaaS Sign] ${job.name}`;
  let text = `Notification ${job.name}`;

  // Jobs mis en file par une version antérieure de l'API : jeton seul, sans lien.
  const data =
    !job.data.link && job.data.token
      ? { ...job.data, link: `${portalBase}/${String(job.data.token)}` }
      : job.data;
  // Les liens contiennent un jeton à usage unique : jamais journalisés.
  const rendered = renderAccountEmail(job.name, data) ?? renderSignerEmail(job.name, data);
  if (rendered) {
    subject = rendered.subject;
    text = rendered.text;
  } else if (job.name === 'completed') {
    subject = 'Signature request completed';
    text = `Request ${String(job.data.requestId ?? '')} is completed.`;
  }

  if (!email) {
    // eslint-disable-next-line no-console
    console.log(`[email] ${job.name} skipped (no email)`, {
      organizationId: job.data.organizationId,
      requestId: job.data.requestId,
      recipientId: job.data.recipientId,
    });
    return;
  }

  try {
    await transporter().sendMail({ from, to: email, subject, text });
    // eslint-disable-next-line no-console
    console.log(`[email] ${job.name} sent to ${email}`);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[email] ${job.name} SMTP failed: ${(err as Error).message}`);
    throw err;
  }
}
