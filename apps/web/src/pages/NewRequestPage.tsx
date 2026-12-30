import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button, PageHeader } from "@gopaas-sign/ui";
import { api } from "../lib/api";

export function NewRequestPage() {
  const { t } = useTranslation(["common", "dashboard", "auth"]);
  const navigate = useNavigate();
  const [documentId, setDocumentId] = useState("");
  const [message, setMessage] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [recipientName, setRecipientName] = useState("");
  const [recipientEmail, setRecipientEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = (await api.createSignatureRequest({
        document_id: documentId,
        expires_at: new Date(expiresAt).toISOString(),
        message: message || undefined,
        ordering: "parallel",
        recipients: [
          {
            name: recipientName,
            email: recipientEmail,
            order_index: 0,
            role_key: "signer",
          },
        ],
      })) as { id?: string };
      navigate(`/requests/${res.id ?? "draft"}`);
    } catch {
      setError(t("common:error.generic"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      <PageHeader title={t("requests.new.title")} />
      <div className="gs-panel">
        <form className="gs-form" onSubmit={onSubmit} style={{ maxWidth: 520 }}>
          <div className="gs-field">
            <label htmlFor="req-doc">{t("requests.document_id")}</label>
            <input
              id="req-doc"
              required
              value={documentId}
              onChange={(e) => setDocumentId(e.target.value)}
            />
          </div>
          <div className="gs-field">
            <label htmlFor="req-expires">{t("requests.expires_at")}</label>
            <input
              id="req-expires"
              type="datetime-local"
              required
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
          </div>
          <div className="gs-field">
            <label htmlFor="req-message">{t("requests.message")}</label>
            <textarea
              id="req-message"
              rows={3}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </div>
          <div className="gs-field">
            <label htmlFor="req-rname">{t("dashboard:col.recipients")}</label>
            <input
              id="req-rname"
              required
              value={recipientName}
              onChange={(e) => setRecipientName(e.target.value)}
            />
          </div>
          <div className="gs-field">
            <label htmlFor="req-remail">{t("auth:login.email")}</label>
            <input
              id="req-remail"
              type="email"
              required
              value={recipientEmail}
              onChange={(e) => setRecipientEmail(e.target.value)}
            />
          </div>
          {error ? <p className="gs-error">{error}</p> : null}
          <Button type="submit" disabled={submitting}>
            {t("requests.new.submit")}
          </Button>
        </form>
      </div>
    </div>
  );
}
