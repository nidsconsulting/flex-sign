import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button, PageHeader } from "@gopaas-sign/ui";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { Logo } from "../components/Logo";
import { useAuth } from "../lib/auth";
import { mfaPath } from "../lib/mfa";
import { useSignupEnabled } from "../lib/signup";

export function LoginPage() {
  const { t } = useTranslation(["auth", "common"]);
  const { login, user, loading, mfaStatus } = useAuth();
  const navigate = useNavigate();
  const signupEnabled = useSignupEnabled();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!loading && user) return <Navigate to={mfaPath(mfaStatus)} replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      // mfa_required → saisie du code ; enrôlement obligatoire → page d'enrôlement.
      const status = await login(email, password);
      navigate(mfaPath(status));
    } catch (err) {
      console.error("login failed", err);
      setError(
        err instanceof Error && err.message
          ? err.message
          : t("common:error.generic"),
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="gs-auth">
      <div className="gs-panel gs-auth__card">
        <div className="gs-auth__brand">
          <h1 aria-label={t("common:app.name")}>
            <Logo size={64} />
          </h1>
          <p>{t("common:app.tagline")}</p>
        </div>
        <PageHeader title={t("login.title")} />
        <form className="gs-form" onSubmit={onSubmit}>
          <div className="gs-field">
            <label htmlFor="login-email">{t("login.email")}</label>
            <input
              id="login-email"
              name="email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="gs-field">
            <label htmlFor="login-password">{t("login.password")}</label>
            <input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {error ? <p className="gs-error" role="alert">{error}</p> : null}
          <Button type="submit" disabled={submitting}>
            {t("login.submit")}
          </Button>
        </form>
        <p style={{ marginTop: "1rem" }}>
          <Link to="/forgot-password">{t("login.forgot")}</Link>
        </p>
        {signupEnabled ? (
          <p style={{ marginTop: "1rem" }}>
            <Link to="/register">{t("register.title")}</Link>
          </p>
        ) : null}
        <div style={{ marginTop: "1.5rem" }}>
          <LanguageSwitcher />
        </div>
      </div>
    </div>
  );
}
