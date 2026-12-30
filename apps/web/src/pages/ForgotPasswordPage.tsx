import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button, PageHeader } from "@gopaas-sign/ui";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { Logo } from "../components/Logo";
import { api } from "../lib/api";

export function ForgotPasswordPage() {
  const { t } = useTranslation(["auth", "common"]);
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await api.forgotPassword({ email });
      setSent(true);
    } catch (err) {
      console.error("forgot password failed", err);
      setError(t("common:error.generic"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="gs-auth">
      <div className="gs-panel gs-auth__card">
        <div className="gs-auth__brand">
          <Logo size={56} />
        </div>
        <PageHeader title={t("forgot.title")} />
        {sent ? (
          <p role="status">{t("forgot.sent")}</p>
        ) : (
          <form className="gs-form" onSubmit={onSubmit}>
            <div className="gs-field">
              <label htmlFor="forgot-email">{t("login.email")}</label>
              <input
                id="forgot-email"
                name="email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            {error ? <p className="gs-error" role="alert">{error}</p> : null}
            <Button type="submit" disabled={submitting}>
              {t("forgot.submit")}
            </Button>
          </form>
        )}
        <p style={{ marginTop: "1rem" }}>
          <Link to="/login">{t("backToLogin")}</Link>
        </p>
        <div style={{ marginTop: "1.5rem" }}>
          <LanguageSwitcher />
        </div>
      </div>
    </div>
  );
}
