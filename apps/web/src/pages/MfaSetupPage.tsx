import { useState, type FormEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import QRCode from "qrcode";
import { GopaasSignApiError } from "@gopaas-sign/api-client";
import { Button, PageHeader } from "@gopaas-sign/ui";
import { Logo } from "../components/Logo";
import { useAuth } from "../lib/auth";

/**
 * Enrôlement MFA (obligatoire en production pour les owners/admins) :
 * génération du secret, QR code `otpauth`, puis confirmation par un code.
 */
export function MfaSetupPage() {
  const { t } = useTranslation(["auth", "common"]);
  const { setupMfa, verifyMfa, logout, user, loading, mfaStatus } = useAuth();
  const navigate = useNavigate();
  const [enrollment, setEnrollment] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (mfaStatus === "challenge") return <Navigate to="/auth/mfa" replace />;

  function codeOf(err: unknown) {
    return err instanceof GopaasSignApiError ? err.body.code : undefined;
  }

  // Démarrage explicite (bouton) : un appel automatique au montage pourrait être
  // rejoué (StrictMode) et remplacer le secret déjà affiché.
  async function onStart() {
    setSubmitting(true);
    setError(null);
    try {
      const { secret, otpauth } = await setupMfa();
      const qr = await QRCode.toDataURL(otpauth, { margin: 1, width: 220 });
      setEnrollment({ secret, qr });
    } catch (err) {
      if (codeOf(err) === "MFA_ALREADY_ENABLED") {
        navigate("/");
        return;
      }
      setError(t("common:error.generic"));
    } finally {
      setSubmitting(false);
    }
  }

  async function onVerify(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await verifyMfa(code.trim());
      navigate("/");
    } catch (err) {
      setError(codeOf(err) === "MFA_INVALID" ? t("mfa.invalid") : t("common:error.generic"));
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
        <PageHeader title={t("mfa.setup")} />
        <p>{t("mfa.enrollIntro")}</p>
        {enrollment ? (
          <form className="gs-form" onSubmit={onVerify}>
            <img src={enrollment.qr} alt={t("mfa.qrAlt")} width={220} height={220} />
            <div className="gs-field">
              <label htmlFor="mfa-secret">{t("mfa.secret")}</label>
              <input id="mfa-secret" readOnly value={enrollment.secret} />
            </div>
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
        ) : (
          <>
            {error ? <p className="gs-error" role="alert">{error}</p> : null}
            <Button type="button" disabled={submitting} onClick={() => void onStart()}>
              {t("mfa.setup")}
            </Button>
          </>
        )}
        <p style={{ marginTop: "1rem" }}>
          <Button type="button" variant="ghost" onClick={() => void onCancel()}>
            {t("backToLogin")}
          </Button>
        </p>
      </div>
    </div>
  );
}
