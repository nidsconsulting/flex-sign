import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import {
  normalizeLocale,
  namespaces,
  supportedLocales,
  type SupportedLocale,
  type Namespace,
} from "@gopaas-sign/i18n";

const localeModules = import.meta.glob(
  "../../../packages/i18n/locales/*/*.json",
  { eager: true, import: "default" },
) as Record<string, Record<string, string>>;

function buildResources() {
  const resources: Record<string, Record<string, Record<string, string>>> = {};
  for (const locale of supportedLocales) {
    resources[locale] = {};
  }
  for (const [path, catalog] of Object.entries(localeModules)) {
    const match = path.match(/locales\/([a-z]{2})\/([a-z]+)\.json$/);
    if (!match) continue;
    const [, locale, ns] = match;
    if (!(supportedLocales as readonly string[]).includes(locale)) continue;
    if (!(namespaces as readonly string[]).includes(ns as Namespace)) continue;
    resources[locale]![ns] = catalog;
  }
  return resources;
}

const initialLng = normalizeLocale(
  typeof navigator !== "undefined" ? navigator.language : "fr",
);

void i18n.use(initReactI18next).init({
  resources: buildResources(),
  lng: initialLng,
  fallbackLng: "fr",
  supportedLngs: [...supportedLocales],
  ns: [...namespaces],
  defaultNS: "common",
  interpolation: {
    escapeValue: false,
    prefix: "{",
    suffix: "}",
  },
  returnNull: false,
});

export function setDocumentLang(locale: SupportedLocale) {
  document.documentElement.lang = locale;
}

setDocumentLang(initialLng);

i18n.on("languageChanged", (lng) => {
  setDocumentLang(normalizeLocale(lng));
});

export { i18n, normalizeLocale, supportedLocales };
export default i18n;
