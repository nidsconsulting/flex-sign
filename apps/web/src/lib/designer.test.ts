import { describe, expect, it } from "vitest";
import {
  clampRect,
  fieldsFromVersion,
  latestVersion,
  moveRect,
  templateRows,
  toVersionPayload,
  validateFields,
  type DesignerField,
} from "./designer";

const field = (over: Partial<DesignerField> = {}): DesignerField => ({
  id: "f1",
  type: "signature",
  page: 1,
  roleKey: "signer",
  required: true,
  rect: { x: 0.6, y: 0.8, width: 0.3, height: 0.07 },
  ...over,
});

describe("latestVersion / fieldsFromVersion", () => {
  it("prend la version la plus récente et recharge ses champs", () => {
    const tpl = {
      id: "t",
      name: "Devis",
      versions: [
        { version: 1, documentId: "d1", fields: [] },
        {
          version: 3,
          documentId: "d3",
          fields: [
            {
              id: "a",
              page: 2,
              x: 0.1,
              y: 0.2,
              width: 0.3,
              height: 0.05,
              type: "date" as const,
              required: false,
              roleKey: "signer_2",
            },
          ],
        },
        { version: 2, documentId: "d2", fields: [] },
      ],
    };
    const v = latestVersion(tpl);
    expect(v?.documentId).toBe("d3");
    expect(fieldsFromVersion(v!)).toEqual([
      {
        id: "a",
        type: "date",
        page: 2,
        roleKey: "signer_2",
        required: false,
        rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.05 },
      },
    ]);
  });

  it("aucune version -> null", () => {
    expect(latestVersion({ id: "t", name: "x" })).toBeNull();
  });
});

describe("moveRect / clampRect", () => {
  it("garde le champ entier dans la page", () => {
    const r = { x: 0, y: 0, width: 0.3, height: 0.1 };
    expect(moveRect(r, 0.95, 0.97)).toEqual({ x: 0.7, y: 0.9, width: 0.3, height: 0.1 });
    expect(moveRect(r, -0.2, -1)).toEqual({ x: 0, y: 0, width: 0.3, height: 0.1 });
  });

  it("borne une taille hors page", () => {
    expect(clampRect({ x: 0.5, y: 0.5, width: 2, height: 0 })).toEqual({
      x: 0,
      y: 0.5,
      width: 1,
      height: 0.001,
    });
  });
});

describe("validateFields", () => {
  it("exige au moins un champ", () => {
    expect(validateFields([])).toBe("no_fields");
  });

  it("refuse deux champs qui se chevauchent sur la même page", () => {
    const a = field();
    const b = field({ id: "f2", rect: { x: 0.7, y: 0.82, width: 0.2, height: 0.05 } });
    expect(validateFields([a, b])).toBe("overlap");
    expect(validateFields([a, { ...b, page: 2 }])).toBeNull();
  });

  it("accepte des champs côte à côte", () => {
    const a = field({ rect: { x: 0, y: 0, width: 0.5, height: 0.1 } });
    const b = field({ id: "f2", rect: { x: 0.5, y: 0, width: 0.5, height: 0.1 } });
    expect(validateFields([a, b])).toBeNull();
  });
});

describe("toVersionPayload", () => {
  it("produit le corps attendu par l'API, arrondi et dans la page", () => {
    const body = toVersionPayload("doc-1", [
      field({ rect: { x: 0.700004, y: 0.123456789, width: 0.299999, height: 0.07 } }),
      field({ id: "f2", type: "date", roleKey: "signer_2", required: false }),
    ]);
    expect(body.document_id).toBe("doc-1");
    expect(body.fields[0]).toEqual({
      page: 1,
      x: 0.7,
      y: 0.1235,
      width: 0.3,
      height: 0.07,
      type: "signature",
      required: true,
      role_key: "signer",
    });
    expect(body.fields[1]).toMatchObject({ type: "date", role_key: "signer_2", required: false });
    for (const f of body.fields) {
      expect(f.x + f.width).toBeLessThanOrEqual(1);
      expect(f.y + f.height).toBeLessThanOrEqual(1);
    }
  });
});

describe("templateRows", () => {
  it("accepte le tableau renvoyé par l'API et l'ancienne forme { data }", () => {
    const rows = [{ id: "t1", name: "Devis" }, { id: "t2" }, null, { name: "sans id" }];
    expect(templateRows(rows)).toEqual([
      { id: "t1", name: "Devis" },
      { id: "t2", name: "t2" },
    ]);
    expect(templateRows({ data: [{ id: "t1", name: "Devis" }] })).toEqual([
      { id: "t1", name: "Devis" },
    ]);
    expect(templateRows(undefined)).toEqual([]);
  });
});
