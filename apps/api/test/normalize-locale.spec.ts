import { describe, expect, it } from 'vitest';
import { normalizeLocale } from '../src/common/utils/normalize-locale';

describe('normalizeLocale', () => {
  it('keeps supported primary tags', () => {
    expect(normalizeLocale('fr')).toBe('fr');
    expect(normalizeLocale('en-US')).toBe('en');
    expect(normalizeLocale('de_DE')).toBe('de');
    expect(normalizeLocale('PT')).toBe('pt');
  });

  it('maps gr alias to el', () => {
    expect(normalizeLocale('gr')).toBe('el');
    expect(normalizeLocale('GR')).toBe('el');
  });

  it('falls back to fr by default', () => {
    expect(normalizeLocale(undefined)).toBe('fr');
    expect(normalizeLocale('')).toBe('fr');
    expect(normalizeLocale('zh')).toBe('fr');
  });

  it('accepts custom fallback', () => {
    expect(normalizeLocale('xx', 'en')).toBe('en');
  });
});
