import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button, PageHeader } from "@gopaas-sign/ui";
import { api } from "../lib/api";

interface DocRow {
  id: string;
  name: string;
}

export function DocumentsPage() {
  const { t } = useTranslation("common");
  const [docs, setDocs] = useState<DocRow[]>([]);
  const [uploading, setUploading] = useState(false);

  async function onUpload(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const input = form.elements.namedItem("file") as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = (await api.uploadDocument(fd)) as { id?: string; name?: string };
      setDocs((prev) => [
        {
          id: res.id ?? `local-${Date.now()}`,
          name: res.name ?? file.name,
        },
        ...prev,
      ]);
      form.reset();
    } catch {
      setDocs((prev) => [
        { id: `local-${Date.now()}`, name: file.name },
        ...prev,
      ]);
      form.reset();
    } finally {
      setUploading(false);
    }
  }

  return (
    <div>
      <PageHeader title={t("nav.documents")} subtitle={t("documents.subtitle")} />
      <div className="gs-panel" style={{ marginBottom: "1.5rem" }}>
        <form className="gs-form" onSubmit={onUpload}>
          <div className="gs-field">
            <label htmlFor="document-file">{t("action.upload")}</label>
            <input id="document-file" name="file" type="file" accept="application/pdf" required />
          </div>
          <Button type="submit" disabled={uploading}>
            {t("action.upload")}
          </Button>
        </form>
      </div>
      <div className="gs-panel">
        {docs.length === 0 ? (
          <p className="gs-muted">{t("empty")}</p>
        ) : (
          <table className="gs-table">
            <thead>
              <tr>
                <th scope="col">ID</th>
                <th scope="col">{t("nav.documents")}</th>
              </tr>
            </thead>
            <tbody>
              {docs.map((doc) => (
                <tr key={doc.id}>
                  <td>{doc.id}</td>
                  <td>{doc.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
