import type { FieldType } from "@gopaas-sign/contracts";
import { clamp01, type NormalizedRect } from "./coords";

/**
 * Logique du designer de modèles, sans DOM : conversion depuis/vers l'API,
 * déplacement borné à la page, contrôles avant publication.
 * Coordonnées normalisées 0..1, origine en haut à gauche, pages à partir de 1.
 */

export interface DesignerField {
  id: string;
  type: FieldType;
  page: number;
  roleKey: string;
  required: boolean;
  rect: NormalizedRect;
}

/**
 * Rôles proposés. Une demande créée depuis le modèle attribue chaque champ au
 * destinataire de même `role_key` (à défaut, au premier destinataire).
 */
export const SIGNER_ROLES = ["signer", "signer_2", "signer_3", "signer_4"] as const;

export interface TemplateVersionLike {
  version: number;
  documentId: string;
  fields: Array<{
    id: string;
    page: number;
    x: number;
    y: number;
    width: number;
    height: number;
    type: FieldType;
    required: boolean;
    roleKey: string;
  }>;
}

export interface TemplateLike {
  id: string;
  name: string;
  currentVersion?: number;
  versions?: TemplateVersionLike[];
}

/** Dernière version publiée (numéro le plus élevé), ou `null`. */
export function latestVersion(template: TemplateLike): TemplateVersionLike | null {
  const versions = template.versions ?? [];
  if (versions.length === 0) return null;
  return versions.reduce((a, b) => (b.version > a.version ? b : a));
}

export function fieldsFromVersion(version: TemplateVersionLike): DesignerField[] {
  return version.fields.map((f) => ({
    id: f.id,
    type: f.type,
    page: f.page,
    roleKey: f.roleKey,
    required: f.required,
    rect: { x: f.x, y: f.y, width: f.width, height: f.height },
  }));
}

/** Garde le rectangle entier dans la page (taille conservée si possible). */
export function clampRect(rect: NormalizedRect): NormalizedRect {
  const width = Math.min(1, Math.max(0.001, rect.width));
  const height = Math.min(1, Math.max(0.001, rect.height));
  return {
    x: Math.min(1 - width, clamp01(rect.x)),
    y: Math.min(1 - height, clamp01(rect.y)),
    width,
    height,
  };
}

/** Place le rectangle à (x, y) normalisés, borné à la page. */
export function moveRect(rect: NormalizedRect, x: number, y: number): NormalizedRect {
  return clampRect({ ...rect, x, y });
}

function overlaps(a: NormalizedRect, b: NormalizedRect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export type DesignerError = "no_fields" | "overlap";

export function validateFields(fields: DesignerField[]): DesignerError | null {
  if (fields.length === 0) return "no_fields";
  for (let i = 0; i < fields.length; i++) {
    for (let j = i + 1; j < fields.length; j++) {
      if (fields[i].page === fields[j].page && overlaps(fields[i].rect, fields[j].rect)) {
        return "overlap";
      }
    }
  }
  return null;
}

const round = (n: number) => Math.round(n * 10000) / 10000;

/** Corps de `POST /templates/{id}/versions`. */
export function toVersionPayload(documentId: string, fields: DesignerField[]) {
  return {
    document_id: documentId,
    fields: fields.map((f) => {
      const r = clampRect(f.rect);
      // L'arrondi ne doit jamais faire sortir le champ de la page.
      const width = round(r.width);
      const height = round(r.height);
      return {
        page: f.page,
        x: Math.min(round(r.x), round(1 - width)),
        y: Math.min(round(r.y), round(1 - height)),
        width,
        height,
        type: f.type,
        required: f.required,
        role_key: f.roleKey,
      };
    }),
  };
}

/** `GET /templates` renvoie un tableau ; accepte aussi `{ data: [...] }`. */
export function templateRows(res: unknown): Array<{ id: string; name: string }> {
  const list = Array.isArray(res)
    ? res
    : res && typeof res === "object" && Array.isArray((res as { data?: unknown }).data)
      ? ((res as { data: unknown[] }).data)
      : [];
  return list.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const o = item as Record<string, unknown>;
    if (typeof o.id !== "string") return [];
    return [{ id: o.id, name: typeof o.name === "string" ? o.name : o.id }];
  });
}
