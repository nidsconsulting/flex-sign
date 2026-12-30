import { useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button, PageHeader } from "@gopaas-sign/ui";
import { GopaasSignApiError } from "@gopaas-sign/api-client";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { Logo } from "./Logo";
import { api } from "../lib/api";

interface Props {
  mode: "activate" | "reset";
}

/** Formulaire commun à l'activation de compte et à la réinitialisation (jeton dans l'URL). */
export function TokenPasswordForm({ mode }: Props) {
  const { t } = useTranslation(["auth", "common"]);
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(token ? null : t("token.invalid"));
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const keys =
    mode === "activate"
      ? { title: "activate.title", submit: "activate.submit", success: "activate.success" }
      : {
          title: "resetPassword.title",
          submit: "resetPassword.submit",
          success: "resetPassword.success",
        };

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 12) return setError(t("password.tooShort"));
    if (password !== confirm) return setError(t("password.mismatch"));
    setSubmitting(true);
    try {
      const body = { token, password };
      await (mode === "activate" ? api.activateAccount(body) : api.resetPassword(body));
      setDone(true);
    } catch (err) {
      console.error(`${mode} failed`, err);
      const code = err instanceof GopaasSignApiError ? err.body.code : undefined;
      setError(
        code === "INVALID_TOKEN"
          ? t("token.invalid")
          : code === "PASSWORD_TOO_SHORT"
            ? t("password.tooShort")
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
        <PageHeader title={t(keys.title)} />
        {done ? (
          <p role="status">{t(keys.success)}</p>
        ) : (
          <form className="gs-form" onSubmit={onSubmit}>
            <div className="gs-field">
              <label htmlFor="token-password">{t("password.new")}</label>
              <input
                id="token-password"
                name="password"
                type="password"
                autoComplete="new-password"
                required
                minLength={12}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <div className="gs-field">
              <label htmlFor="token-confirm">{t("password.confirm")}</label>
              <input
                id="token-confirm"
                name="confirm"
                type="password"
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </div>
            {error ? <p className="gs-error" role="alert">{error}</p> : null}
            <Button type="submit" disabled={submitting || !token}>
              {t(keys.submit)}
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
