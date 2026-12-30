import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { namespaces, normalizeLocale, supportedLocales } from "./shared.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "locales");

function flattenKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([key, value]) => {
    const next = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return flattenKeys(value as Record<string, unknown>, next);
    }
    return [next];
  });
}

describe("i18n catalogs", () => {
  it("normalizes gr alias to el", () => {
    expect(normalizeLocale("gr")).toBe("el");
    expect(normalizeLocale("EL")).toBe("el");
  });

  it("has identical keys across all 7 locales and namespaces", () => {
    const reference = new Map<string, string[]>();

    for (const ns of namespaces) {
      const fr = JSON.parse(readFileSync(path.join(root, "fr", `${ns}.json`), "utf8"));
      reference.set(ns, flattenKeys(fr).sort());
    }

    for (const locale of supportedLocales) {
      const files = readdirSync(path.join(root, locale)).filter((f) => f.endsWith(".json"));
      expect(files.sort()).toEqual([...namespaces].map((n) => `${n}.json`).sort());

      for (const ns of namespaces) {
        const data = JSON.parse(readFileSync(path.join(root, locale, `${ns}.json`), "utf8"));
        expect(flattenKeys(data).sort(), `${locale}/${ns}`).toEqual(reference.get(ns));
      }
    }
  });
});
