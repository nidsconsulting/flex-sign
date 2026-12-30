/**
 * Base publique de la console (sans « / » final), utilisée pour les liens
 * d'activation et de réinitialisation envoyés par email.
 * Obligatoire en production (validée au démarrage) ; valeur de dev sinon.
 */
export function publicBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.PUBLIC_BASE_URL?.trim();
  if (value) return value.replace(/\/+$/, '');
  if (env.NODE_ENV === 'production') {
    throw new Error('PUBLIC_BASE_URL is required in production');
  }
  return 'http://localhost:5173';
}
