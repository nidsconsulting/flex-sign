/**
 * Connexion « propriétaire » des tests (amorçage et nettoyage hors RLS) :
 * `DATABASE_URL_OWNER` si défini, sinon `DATABASE_URL`. Ainsi la CI peut
 * exécuter l'API testée sous le rôle runtime (`DATABASE_URL` =
 * gopaas_sign_app) tout en préparant les données avec le propriétaire.
 * Appelée après le chargement du `.env` (pas à l'import).
 */
export function ownerDb(): { datasources: { db: { url: string } } } {
  const url = process.env.DATABASE_URL_OWNER || process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL (ou DATABASE_URL_OWNER) requis pour les tests');
  return { datasources: { db: { url } } };
}
