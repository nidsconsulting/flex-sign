import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button, PageHeader } from "@gopaas-sign/ui";
import { GopaasSignApiError } from "@gopaas-sign/api-client";
import { FieldType, type FieldType as FieldTypeValue } from "@gopaas-sign/contracts";
import * as pdfjs from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { api } from "../lib/api";
import { normalizedToStyle } from "../lib/coords";
import {
  SIGNER_ROLES,
  clampRect,
  fieldsFromVersion,
  latestVersion,
  moveRect,
  toVersionPayload,
  validateFields,
  type DesignerField,
  type TemplateLike,
  type TemplateVersionLike,
} from "../lib/designer";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

const FIELD_TYPES = Object.values(FieldType) as FieldTypeValue[];

/** Taille par défaut d'un nouveau champ, en points PDF (zoom 1). */
const DEFAULT_SIZE: Record<FieldTypeValue, { w: number; h: number }> = {
  signature: { w: 180, h: 56 },
  initials: { w: 80, h: 40 },
  text: { w: 160, h: 32 },
  name: { w: 160, h: 32 },
  date: { w: 120, h: 32 },
  checkbox: { w: 24, h: 24 },
};

/** Pas de déplacement au clavier (fraction de page). */
const KEY_STEP = 0.005;

type Drag =
  | { kind: "new"; type: FieldTypeValue }
  | { kind: "move"; id: string; offsetX: number; offsetY: number };

interface PageSize {
  width: number;
  height: number;
}

function errorCode(err: unknown): string {
  return err instanceof GopaasSignApiError ? err.body.code : "NETWORK_ERROR";
}

export function DesignerPage() {
  const { id = "" } = useParams();
  const [search] = useSearchParams();
  const { t } = useTranslation(["designer", "common"]);

  const [template, setTemplate] = useState<TemplateLike | null>(null);
  const [documentId, setDocumentId] = useState<string | null>(null);
  const [pdf, setPdf] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [pageSizes, setPageSizes] = useState<PageSize[]>([]);
  const [zoom, setZoom] = useState(1);
  const [fields, setFields] = useState<DesignerField[]>([]);
  const [publishedVersion, setPublishedVersion] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const drag = useRef<Drag | null>(null);
  const pageRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const canvasRefs = useRef<Record<number, HTMLCanvasElement | null>>({});

  const selected = useMemo(
    () => fields.find((f) => f.id === selectedId) ?? null,
    [fields, selectedId],
  );

  // 1. Modèle : dernière version publiée (document + champs).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const tpl = (await api.getTemplate(id)) as TemplateLike;
        if (cancelled) return;
        setTemplate(tpl);
        const v = latestVersion(tpl);
        if (v) {
          setDocumentId(v.documentId);
          setFields(fieldsFromVersion(v));
          setPublishedVersion(v.version);
        } else {
          setDocumentId(search.get("document"));
        }
      } catch (err) {
        if (!cancelled) setLoadError(errorCode(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, search]);

  // 2. PDF source, lu via l'API.
  useEffect(() => {
    if (!documentId) return;
    let cancelled = false;
    let loaded: pdfjs.PDFDocumentProxy | null = null;
    void (async () => {
      try {
        const blob = await api.getDocumentFile(documentId);
        const data = new Uint8Array(await blob.arrayBuffer());
        loaded = await pdfjs.getDocument({ data }).promise;
        const sizes: PageSize[] = [];
        for (let n = 1; n <= loaded.numPages; n++) {
          const vp = (await loaded.getPage(n)).getViewport({ scale: 1 });
          sizes.push({ width: vp.width, height: vp.height });
        }
        if (cancelled) return;
        setPageSizes(sizes);
        setPdf(loaded);
      } catch (err) {
        if (!cancelled) setLoadError(errorCode(err));
      }
    })();
    return () => {
      cancelled = true;
      void loaded?.destroy();
    };
  }, [documentId]);

  // 3. Rendu des pages (et à chaque changement de zoom).
  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    const ratio = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    void (async () => {
      for (let n = 1; n <= pdf.numPages; n++) {
        if (cancelled) return;
        const canvas = canvasRefs.current[n];
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) continue;
        const page = await pdf.getPage(n);
        const viewport = page.getViewport({ scale: zoom * ratio });
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: ctx, viewport }).promise;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf, zoom]);

  function update(next: (prev: DesignerField[]) => DesignerField[]) {
    setFields(next);
    setDirty(true);
    setStatus(null);
    setError(null);
  }

  function patchSelected(patch: Partial<DesignerField>) {
    if (!selected) return;
    update((prev) => prev.map((f) => (f.id === selected.id ? { ...f, ...patch } : f)));
  }

  /** Ajoute un champ centré en (cx, cy) normalisés sur la page donnée. */
  function addField(type: FieldTypeValue, page: number, cx: number, cy: number) {
    const size = pageSizes[page - 1] ?? { width: 612, height: 792 };
    const width = DEFAULT_SIZE[type].w / size.width;
    const height = DEFAULT_SIZE[type].h / size.height;
    const field: DesignerField = {
      id: `new-${Date.now()}`,
      type,
      page,
      roleKey: SIGNER_ROLES[0],
      required: true,
      rect: moveRect({ x: 0, y: 0, width, height }, cx - width / 2, cy - height / 2),
    };
    update((prev) => [...prev, field]);
    setSelectedId(field.id);
  }

  /** Page la plus visible dans la zone de défilement (ajout au clic/clavier). */
  function visiblePage(): number {
    let best = 1;
    let bestArea = -1;
    for (const [key, el] of Object.entries(pageRefs.current)) {
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const area = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
      if (area > bestArea) {
        bestArea = area;
        best = Number(key);
      }
    }
    return best;
  }

  function onDrop(page: number, e: ReactDragEvent<HTMLDivElement>) {
    e.preventDefault();
    const current = drag.current;
    drag.current = null;
    const host = pageRefs.current[page];
    if (!current || !host) return;
    const box = host.getBoundingClientRect();
    if (current.kind === "new") {
      addField(
        current.type,
        page,
        (e.clientX - box.left) / box.width,
        (e.clientY - box.top) / box.height,
      );
      return;
    }
    const x = (e.clientX - box.left - current.offsetX) / box.width;
    const y = (e.clientY - box.top - current.offsetY) / box.height;
    update((prev) =>
      prev.map((f) => (f.id === current.id ? { ...f, page, rect: moveRect(f.rect, x, y) } : f)),
    );
  }

  function onFieldKey(field: DesignerField, e: ReactKeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-KEY_STEP, 0],
      ArrowRight: [KEY_STEP, 0],
      ArrowUp: [0, -KEY_STEP],
      ArrowDown: [0, KEY_STEP],
    };
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setSelectedId(field.id);
    } else if (moves[e.key]) {
      e.preventDefault();
      const [dx, dy] = moves[e.key];
      setSelectedId(field.id);
      update((prev) =>
        prev.map((f) =>
          f.id === field.id ? { ...f, rect: moveRect(f.rect, f.rect.x + dx, f.rect.y + dy) } : f,
        ),
      );
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      update((prev) => prev.filter((f) => f.id !== field.id));
      setSelectedId(null);
    }
  }

  async function onUpload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const input = e.currentTarget.elements.namedItem("file") as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = (await api.uploadDocument(fd)) as { id: string };
      setDocumentId(res.id);
    } catch (err) {
      setError(`${t("error.upload")} (${errorCode(err)})`);
    } finally {
      setBusy(false);
    }
  }

  async function onPublish() {
    if (!documentId) return;
    const problem = validateFields(fields);
    if (problem) {
      setError(t(`error.${problem}`));
      return;
    }
    if (!window.confirm(t("confirm.publish"))) return;
    setBusy(true);
    setError(null);
    try {
      const v = (await api.createTemplateVersion(
        id,
        toVersionPayload(documentId, fields),
      )) as TemplateVersionLike;
      setFields(fieldsFromVersion(v));
      setPublishedVersion(v.version);
      setDirty(false);
      setSelectedId(null);
      setStatus(t("status.published", { version: v.version }));
    } catch (err) {
      setError(`${t("error.publish")} (${errorCode(err)})`);
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div>
        <PageHeader title={t("title")} />
        <p className="gs-error" role="alert">
          {t("error.load")} ({loadError})
        </p>
      </div>
    );
  }

  const versionText =
    publishedVersion === null
      ? t("version.none")
      : `${t("version.label", { version: publishedVersion })}${dirty ? ` · ${t("status.unsaved")}` : ""}`;

  return (
    <div>
      <PageHeader
        title={template ? `${t("title")} · ${template.name}` : t("title")}
        subtitle={versionText}
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.1) * 10) / 10))}
            >
              {t("toolbar.zoom_out")}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setZoom(1)}>
              {t("toolbar.zoom_reset")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setZoom((z) => Math.min(2, Math.round((z + 0.1) * 10) / 10))}
            >
              {t("toolbar.zoom_in")}
            </Button>
            <Button
              type="button"
              onClick={() => void onPublish()}
              disabled={busy || !pdf || (!dirty && publishedVersion !== null)}
            >
              {t("toolbar.publish")}
            </Button>
          </>
        }
      />
      {error ? (
        <p className="gs-error" role="alert">
          {error}
        </p>
      ) : null}
      {status ? <p role="status">{status}</p> : null}

      {!documentId ? (
        <div className="gs-panel">
          <p>{t("no_document")}</p>
          <form className="gs-form" onSubmit={(e) => void onUpload(e)}>
            <div className="gs-field">
              <label htmlFor="designer-file">{t("action.choose_pdf")}</label>
              <input id="designer-file" name="file" type="file" accept="application/pdf" required />
            </div>
            <Button type="submit" disabled={busy}>
              {t("common:action.upload")}
            </Button>
          </form>
        </div>
      ) : (
        <>
          <p className="gs-muted">
            {t("hint.drag")} · {t("hint.keyboard")}
          </p>
          <div className="gs-designer">
            <aside className="gs-designer__tools" aria-label={t("toolbar.add_field")}>
              <h2 style={{ marginTop: 0, fontSize: "1rem" }}>{t("toolbar.add_field")}</h2>
              <div className="gs-tool-list">
                {FIELD_TYPES.map((type) => (
                  <Button
                    key={type}
                    type="button"
                    variant="secondary"
                    draggable
                    disabled={!pdf}
                    onClick={() => addField(type, selected?.page ?? visiblePage(), 0.5, 0.5)}
                    onDragStart={(e) => {
                      drag.current = { kind: "new", type };
                      e.dataTransfer.effectAllowed = "copy";
                      e.dataTransfer.setData("text/plain", type);
                    }}
                    onDragEnd={() => {
                      drag.current = null;
                    }}
                  >
                    {t(`field.${type}`)}
                  </Button>
                ))}
              </div>
            </aside>

            <div className="gs-designer__canvas-wrap">
              {!pdf ? (
                <p className="gs-muted" role="status">
                  {t("common:loading")}
                </p>
              ) : (
                pageSizes.map((size, i) => {
                  const page = i + 1;
                  return (
                    <div
                      key={page}
                      className="gs-pdf-page"
                      ref={(el) => {
                        pageRefs.current[page] = el;
                      }}
                      style={{ width: `${size.width * zoom}px`, height: `${size.height * zoom}px` }}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => onDrop(page, e)}
                      onClick={(e) => {
                        if (e.target === e.currentTarget || e.target instanceof HTMLCanvasElement) {
                          setSelectedId(null);
                        }
                      }}
                    >
                      <canvas
                        ref={(el) => {
                          canvasRefs.current[page] = el;
                        }}
                        role="img"
                        aria-label={`${t("prop.page")} ${page}`}
                      />
                      {fields
                        .filter((f) => f.page === page)
                        .map((field) => (
                          <div
                            key={field.id}
                            className="gs-field-box"
                            data-selected={selectedId === field.id}
                            style={normalizedToStyle(field.rect)}
                            role="button"
                            tabIndex={0}
                            aria-label={`${t(`field.${field.type}`)} · ${t(`role.${field.roleKey}`)}`}
                            draggable
                            onDragStart={(e) => {
                              const r = e.currentTarget.getBoundingClientRect();
                              drag.current = {
                                kind: "move",
                                id: field.id,
                                offsetX: e.clientX - r.left,
                                offsetY: e.clientY - r.top,
                              };
                              e.dataTransfer.effectAllowed = "move";
                              e.dataTransfer.setData("text/plain", field.id);
                              setSelectedId(field.id);
                            }}
                            onDragEnd={() => {
                              drag.current = null;
                            }}
                            onClick={() => setSelectedId(field.id)}
                            onKeyDown={(e) => onFieldKey(field, e)}
                          >
                            {t(`field.${field.type}`)} · {t(`role.${field.roleKey}`)}
                          </div>
                        ))}
                    </div>
                  );
                })
              )}
            </div>

            <aside className="gs-designer__props" aria-label={t("panel.properties")}>
              <h2 style={{ marginTop: 0, fontSize: "1rem" }}>{t("panel.properties")}</h2>
              {!selected ? (
                <p className="gs-muted">{t("common:empty")}</p>
              ) : (
                <div className="gs-form">
                  <div className="gs-field">
                    <label htmlFor="field-type">{t("prop.type")}</label>
                    <select
                      id="field-type"
                      value={selected.type}
                      onChange={(e) => patchSelected({ type: e.target.value as FieldTypeValue })}
                    >
                      {FIELD_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {t(`field.${type}`)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="gs-field">
                    <label htmlFor="field-role">{t("prop.role")}</label>
                    <select
                      id="field-role"
                      value={selected.roleKey}
                      onChange={(e) => patchSelected({ roleKey: e.target.value })}
                    >
                      {SIGNER_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {t(`role.${role}`)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="gs-field">
                    <label htmlFor="field-page">{t("prop.page")}</label>
                    <input id="field-page" type="number" readOnly value={selected.page} />
                  </div>
                  <div className="gs-field">
                    <label htmlFor="field-width">{t("prop.width")}</label>
                    <input
                      id="field-width"
                      type="number"
                      min={1}
                      max={100}
                      step={0.5}
                      value={Math.round(selected.rect.width * 1000) / 10}
                      onChange={(e) =>
                        patchSelected({
                          rect: clampRect({ ...selected.rect, width: Number(e.target.value) / 100 }),
                        })
                      }
                    />
                  </div>
                  <div className="gs-field">
                    <label htmlFor="field-height">{t("prop.height")}</label>
                    <input
                      id="field-height"
                      type="number"
                      min={1}
                      max={100}
                      step={0.5}
                      value={Math.round(selected.rect.height * 1000) / 10}
                      onChange={(e) =>
                        patchSelected({
                          rect: clampRect({ ...selected.rect, height: Number(e.target.value) / 100 }),
                        })
                      }
                    />
                  </div>
                  <div className="gs-consent">
                    <input
                      id="field-required"
                      type="checkbox"
                      checked={selected.required}
                      onChange={(e) => patchSelected({ required: e.target.checked })}
                    />
                    <label htmlFor="field-required">{t("prop.required")}</label>
                  </div>
                  <Button
                    type="button"
                    variant="danger"
                    onClick={() => {
                      update((prev) => prev.filter((f) => f.id !== selected.id));
                      setSelectedId(null);
                    }}
                  >
                    {t("common:action.delete")}
                  </Button>
                </div>
              )}
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
