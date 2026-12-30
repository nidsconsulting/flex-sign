/** Supported BCP47 primary tags for GoPaaS Sign V1. */
export const SUPPORTED_LOCALES = ['fr', 'en', 'de', 'pt', 'it', 'es', 'el'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

const ALIASES: Record<string, SupportedLocale> = {
  gr: 'el',
  gre: 'el',
  ell: 'el',
  fra: 'fr',
  fre: 'fr',
  eng: 'en',
  deu: 'de',
  ger: 'de',
  por: 'pt',
  ita: 'it',
  spa: 'es',
};

/**
 * Normalizes an input locale tag to a supported primary language.
 * Alias `gr` → `el`. Falls back to `fr` when unknown.
 */
export function normalizeLocale(input?: string | null, fallback: SupportedLocale = 'fr'): SupportedLocale {
  if (!input || !input.trim()) {
    return fallback;
  }
  const primary = input.trim().toLowerCase().replace('_', '-').split('-')[0] ?? '';
  if ((SUPPORTED_LOCALES as readonly string[]).includes(primary)) {
    return primary as SupportedLocale;
  }
  if (primary in ALIASES) {
    return ALIASES[primary];
  }
  return fallback;
}
