import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button, PageHeader } from "@gopaas-sign/ui";
import { GopaasSignApiError } from "@gopaas-sign/api-client";
import { api } from "../lib/api";
import { templateRows } from "../lib/designer";

interface TemplateRow {
  id: string;
  name: string;
}

export function TemplatesPage() {
  const { t } = useTranslation("common");
  const navigate = useNavigate();
  const [rows, setRows] = useState<TemplateRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await api.listTemplates();
        if (!cancelled) setRows(templateRows(res));
      } catch {
        if (!cancelled) setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** Crée le modèle avec son PDF, puis ouvre le designer pour placer les champs. */
  async function onCreate(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const name = (form.elements.namedItem("name") as HTMLInputElement).value.trim();
    const file = (form.elements.namedItem("file") as HTMLInputElement).files?.[0];
    if (!name || !file) return;
    setCreating(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const doc = (await api.uploadDocument(fd)) as { id: string };
      const tpl = (await api.createTemplate({ name })) as { id: string };
      navigate(`/templates/${tpl.id}/designer?document=${encodeURIComponent(doc.id)}`);
    } catch (err) {
      const code = err instanceof GopaasSignApiError ? err.body.code : "NETWORK_ERROR";
      setError(`${t("templates.error_create")} (${code})`);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div>
      <PageHeader title={t("nav.templates")} subtitle={t("templates.subtitle")} />

      <div className="gs-panel">
        <h2 style={{ marginTop: 0, fontSize: "1rem" }}>{t("templates.create_title")}</h2>
        <form className="gs-form" onSubmit={(e) => void onCreate(e)}>
          <div className="gs-field">
            <label htmlFor="template-name">{t("templates.name")}</label>
            <input id="template-name" name="name" required maxLength={200} />
          </div>
          <div className="gs-field">
            <label htmlFor="template-file">{t("templates.pdf")}</label>
            <input id="template-file" name="file" type="file" accept="application/pdf" required />
          </div>
          {error ? (
            <p className="gs-error" role="alert">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={creating}>
            {t("templates.create")}
          </Button>
        </form>
      </div>

      <div className="gs-panel">
        {loading ? (
          <p className="gs-muted" role="status">
            {t("loading")}
          </p>
        ) : loadError ? (
          <p className="gs-error" role="alert">
            {t("templates.error_load")}
          </p>
        ) : rows.length === 0 ? (
          <p className="gs-muted">{t("empty")}</p>
        ) : (
          <table className="gs-table">
            <thead>
              <tr>
                <th scope="col">{t("nav.templates")}</th>
                <th scope="col" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.name}</td>
                  <td>
                    <Button
                      variant="secondary"
                      type="button"
                      onClick={() => navigate(`/templates/${row.id}/designer`)}
                    >
                      {t("templates.open_designer")}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
