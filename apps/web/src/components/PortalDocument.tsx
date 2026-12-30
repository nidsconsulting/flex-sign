import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import * as pdfjs from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { api } from "../lib/api";
import { fetchPortalDocument } from "../lib/portal-document";

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

interface Props {
  sessionId: string;
  signingAccess: string | undefined;
  /** Erreur de chargement (ex. `403 OTP_REQUIRED`) : laissée au portail. */
  onError: (err: unknown) => void;
}

/**
 * Document à signer : pages rendues par pdf.js et lien de téléchargement.
 * Le PDF est lu par `GET /public/sessions/{id}/document` avec le secret
 * d'accès de la session, puis servi localement en URL `blob:`.
 */
export function PortalDocument({ sessionId, signingAccess, onError }: Props) {
  const { t } = useTranslation(["signing"]);
  const [url, setUrl] = useState<string | null>(null);
  const [pdf, setPdf] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [renderError, setRenderError] = useState(false);
  const canvases = useRef<Array<HTMLCanvasElement | null>>([]);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    let cancelled = false;
    let revoke: (() => void) | undefined;
    void (async () => {
      try {
        const doc = await fetchPortalDocument(api, sessionId, signingAccess);
        revoke = doc.revoke;
        if (cancelled) return doc.revoke();
        setUrl(doc.url);
        try {
          // pdf.js détache le tampon reçu : lui passer une copie.
          const loaded = await pdfjs.getDocument({ data: new Uint8Array(doc.bytes.slice(0)) })
            .promise;
          if (!cancelled) setPdf(loaded);
        } catch {
          if (!cancelled) setRenderError(true);
        }
      } catch (err) {
        if (cancelled) return;
        setRenderError(true);
        onErrorRef.current(err);
      }
    })();
    return () => {
      cancelled = true;
      revoke?.();
    };
  }, [sessionId, signingAccess]);

  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    void (async () => {
      try {
        for (let n = 1; n <= pdf.numPages && !cancelled; n++) {
          const page = await pdf.getPage(n);
          const canvas = canvases.current[n - 1];
          const ctx = canvas?.getContext("2d");
          if (!canvas || !ctx) continue;
          const viewport = page.getViewport({ scale: 1.25 });
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvasContext: ctx, viewport }).promise;
        }
      } catch {
        if (!cancelled) setRenderError(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf]);

  return (
    <div className="gs-panel" data-testid="portal-document">
      {pdf ? (
        <div style={{ display: "grid", gap: "0.75rem", maxHeight: 640, overflow: "auto" }}>
          {Array.from({ length: pdf.numPages }, (_, i) => (
            <canvas
              key={i}
              ref={(el) => {
                canvases.current[i] = el;
              }}
              // role="img" : sans rôle, un canvas n'a pas de nom accessible.
              role="img"
              aria-label={t("doc.page", { page: i + 1 })}
              style={{ width: "100%", height: "auto", border: "1px solid #e2e8f0" }}
            />
          ))}
        </div>
      ) : renderError ? (
        <p role="alert" className="gs-muted">
          {t("doc.error")}
        </p>
      ) : (
        <p role="status" className="gs-muted">
          …
        </p>
      )}
      {url ? (
        <p style={{ marginBottom: 0 }}>
          <a href={url} download="document.pdf">
            {t("doc.download")}
          </a>
        </p>
      ) : null}
    </div>
  );
}
