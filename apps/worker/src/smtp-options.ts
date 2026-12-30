export interface SmtpOptions {
  host: string;
  port: number;
  secure: boolean;
  auth?: { user: string; pass: string };
  requireTLS: boolean;
}

/**
 * Options de transport SMTP dérivées de l'environnement.
 * - Port 465 ou SMTP_SECURE=true : TLS implicite.
 * - Sinon, en production : STARTTLS obligatoire (jamais d'envoi en clair).
 * - Local (Mailpit, 1025) : ni TLS ni auth.
 * Les identifiants ne sont jamais journalisés.
 */
export function buildSmtpOptions(env: NodeJS.ProcessEnv): SmtpOptions {
  const port = Number(env.SMTP_PORT ?? 1025);
  const secure = env.SMTP_SECURE === 'true' || port === 465;
  const requireTLS = env.NODE_ENV === 'production' && !secure;
  return {
    host: env.SMTP_HOST ?? 'localhost',
    port,
    secure,
    requireTLS,
    auth:
      env.SMTP_USER && env.SMTP_PASSWORD
        ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD }
        : undefined,
  };
}
