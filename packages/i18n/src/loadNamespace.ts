import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  normalizeLocale,
  namespaces,
  type Catalog,
  type Namespace,
} from "./shared.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Load a JSON namespace catalog for a locale (Node / build-time helper). */
export function loadNamespace(locale: string, namespace: Namespace): Catalog {
  const normalized = normalizeLocale(locale);
  if (!(namespaces as readonly string[]).includes(namespace)) {
    throw new Error(`Unknown namespace: ${namespace}`);
  }
  const path = join(__dirname, "..", "locales", normalized, `${namespace}.json`);
  const raw = readFileSync(path, "utf8");
  return JSON.parse(raw) as Catalog;
}
