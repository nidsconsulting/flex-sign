/** Source du PDF à signer (sous-ensemble du client API). */
export interface PortalDocumentSource {
  getPublicDocument(sessionId: string, opts?: { signingAccess?: string }): Promise<Blob>;
}

export interface PortalDocument {
  /** Octets du PDF, pour pdf.js. */
  bytes: ArrayBuffer;
  /** URL `blob:` locale pour le lien de téléchargement (le jeton n'y figure pas). */
  url: string;
  revoke: () => void;
}

/**
 * Charge le PDF à signer avec le secret d'accès de la session (`X-Signing-Access`).
 * Les erreurs de l'API (dont `403 OTP_REQUIRED`) sont propagées telles quelles.
 */
export async function fetchPortalDocument(
  client: PortalDocumentSource,
  sessionId: string,
  signingAccess: string | undefined,
): Promise<PortalDocument> {
  const blob = await client.getPublicDocument(sessionId, { signingAccess });
  const bytes = await blob.arrayBuffer();
  const url = URL.createObjectURL(blob);
  return { bytes, url, revoke: () => URL.revokeObjectURL(url) };
}
