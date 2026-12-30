export const supportedLocales = ["fr", "en", "de", "pt", "it", "es", "el"] as const;
export type SupportedLocale = (typeof supportedLocales)[number];

export const namespaces = [
  "common",
  "dashboard",
  "designer",
  "signing",
  "emails",
  "errors",
  "evidence",
  "auth",
  "admin",
] as const;
export type Namespace = (typeof namespaces)[number];

/** Normalize locale aliases (`gr` → `el`). Falls back to `fr` if unknown. */
export function normalizeLocale(input: string | null | undefined): SupportedLocale {
  if (!input) return "fr";
  const raw = input.trim().toLowerCase().replace("_", "-");
  const primary = raw.split("-")[0] ?? raw;
  if (primary === "gr") return "el";
  if ((supportedLocales as readonly string[]).includes(primary)) {
    return primary as SupportedLocale;
  }
  return "fr";
}

export type Catalog = Record<string, string>;

export function t(
  catalog: Catalog,
  key: string,
  vars?: Record<string, string | number>,
): string {
  let value = catalog[key] ?? key;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      value = value.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
    }
  }
  return value;
}
