import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { GopaasSignApiError } from "@gopaas-sign/api-client";
import { Button, PageHeader } from "@gopaas-sign/ui";
import { Logo } from "../components/Logo";
import { useAuth } from "../lib/auth";
import { mfaPath } from "../lib/mfa";

/** Saisie du code TOTP après connexion (`mfa_required`). */
export function MfaPage() {
  const { t } = useTranslation(["auth", "common"]);
  const { challengeMfa, logout, user, loading, mfaStatus } = useAuth();
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (mfaStatus !== "challenge") return <Navigate to={mfaPath(mfaStatus)} replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await challengeMfa(code.trim());
      navigate("/");
    } catch (err) {
      const errCode = err instanceof GopaasSignApiError ? err.body.code : undefined;
      setError(errCode === "MFA_INVALID" ? t("mfa.invalid") : t("common:error.generic"));
    } finally {
      setSubmitting(false);
    }
  }

  async function onCancel() {
    await logout();
    navigate("/login");
  }

  return (
    <div className="gs-auth">
      <div className="gs-panel gs-auth__card">
        <div className="gs-auth__brand">
          <Logo size={56} />
        </div>
        <PageHeader title={t("mfa.title")} />
        <p>{t("mfa.challengeIntro")}</p>
        <form className="gs-form" onSubmit={onSubmit}>
          <div className="gs-field">
            <label htmlFor="mfa-code">{t("mfa.code")}</label>
            <input
              id="mfa-code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </div>
          {error ? <p className="gs-error" role="alert">{error}</p> : null}
          <Button type="submit" disabled={submitting}>
            {t("mfa.verify")}
          </Button>
        </form>
        <p style={{ marginTop: "1rem" }}>
          <Button type="button" variant="ghost" onClick={() => void onCancel()}>
            {t("backToLogin")}
          </Button>
        </p>
      </div>
    </div>
  );
}
