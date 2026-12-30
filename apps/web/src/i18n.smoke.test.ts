import { describe, expect, it } from "vitest";
import { normalizeLocale, loadNamespace, supportedLocales } from "@gopaas-sign/i18n";

describe("i18n smoke", () => {
  it("normalizeLocale maps aliases and fallbacks", () => {
    expect(normalizeLocale("fr-FR")).toBe("fr");
    expect(normalizeLocale("gr")).toBe("el");
    expect(normalizeLocale("zz")).toBe("fr");
  });

  it("loads catalogs for all supported locales", () => {
    for (const locale of supportedLocales) {
      const common = loadNamespace(locale, "common");
      expect(common["app.name"]).toBeTruthy();
      const auth = loadNamespace(locale, "auth");
      expect(auth["login.title"]).toBeTruthy();
    }
  });
});
