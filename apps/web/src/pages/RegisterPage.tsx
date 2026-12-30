import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button, PageHeader } from "@gopaas-sign/ui";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { Logo } from "../components/Logo";
import { useAuth } from "../lib/auth";

export function RegisterPage() {
  const { t } = useTranslation(["auth", "common"]);
  const { register, user, loading } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [orgName, setOrgName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!loading && user) return <Navigate to="/" replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await register({ email, password, organization_name: orgName });
      navigate("/");
    } catch (err) {
      console.error("register failed", err);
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
          <Logo size={56} />
        </div>
        <PageHeader title={t("register.title")} />
        <form className="gs-form" onSubmit={onSubmit}>
          <div className="gs-field">
            <label htmlFor="register-org">{t("register.org_name")}</label>
            <input
              id="register-org"
              name="org_name"
              required
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
            />
          </div>
          <div className="gs-field">
            <label htmlFor="register-email">{t("login.email")}</label>
            <input
              id="register-email"
              name="email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className="gs-field">
            <label htmlFor="register-password">{t("login.password")}</label>
            <input
              id="register-password"
              name="password"
              type="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {error ? <p className="gs-error" role="alert">{error}</p> : null}
          <Button type="submit" disabled={submitting}>
            {t("register.submit")}
          </Button>
        </form>
        <p style={{ marginTop: "1rem" }}>
          <Link to="/login">{t("login.title")}</Link>
        </p>
        <div style={{ marginTop: "1.5rem" }}>
          <LanguageSwitcher />
        </div>
      </div>
    </div>
  );
}
