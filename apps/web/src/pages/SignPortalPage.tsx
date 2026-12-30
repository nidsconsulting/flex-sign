import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button, PageHeader } from "@gopaas-sign/ui";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { SignaturePad } from "../components/SignaturePad";
import { PortalDocument } from "../components/PortalDocument";
import { api } from "../lib/api";
import {
  isAlreadyDoneError,
  isOtpRequiredError,
  isRequestNotOpenError,
  otpErrorKey,
  otpRequiredOf,
  terminalStateOf,
} from "../lib/portal-otp";

const CONSENT_VERSION = "2026-01";

interface PortalField {
  id: string;
  type: string;
  label: string;
  required?: boolean;
}

export function SignPortalPage() {
  const { token = "" } = useParams();
  const { t } = useTranslation(["signing", "common", "designer"]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [consent, setConsent] = useState(false);
  const [signature, setSignature] = useState<string | null>(null);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [declineReason, setDeclineReason] = useState("");
  const [status, setStatus] = useState<
    | "loading"
    | "otp"
    | "idle"
    | "done"
    | "declined"
    | "alreadySigned"
    | "alreadyDeclined"
    | "error"
  >("loading");
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<PortalField[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [otpCode, setOtpCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);
  // Secret d'accès rendu par otp/verify : en mémoire seulement (un
  // rechargement rouvre la session et redemande un code).
  const signingAccess = useRef<string | undefined>(undefined);
  const withAccess = () => ({ signingAccess: signingAccess.current });

  const current = fields[index];

  /** Charge la demande ; `403 OTP_REQUIRED` -> saisie du code. */
  async function loadView(sid: string, isCancelled: () => boolean = () => false) {
    try {
      const view = (await api.getPublicRequest(sid, withAccess())) as {
        message?: string;
        fields?: Array<{
          id: string;
          type: string;
          label_i18n_key?: string | null;
          required?: boolean;
        }>;
      };
      if (isCancelled()) return;
      // Déjà signé / refusé : lecture seule, pas d'interface de signature.
      const terminal = terminalStateOf(view);
      if (terminal) {
        setStatus(terminal === "completed" ? "alreadySigned" : "alreadyDeclined");
        return;
      }
      setMessage(view.message ?? null);
      const mapped =
        view.fields?.map((f) => ({
          id: f.id,
          type: f.type,
          label: f.label_i18n_key ?? f.type,
          required: f.required,
        })) ?? [];
      setFields(
        mapped.length > 0
          ? mapped
          : [{ id: "local-signature", type: "signature", label: "signature" }],
      );
      setStatus("idle");
    } catch (err) {
      if (isCancelled()) return;
      if (isOtpRequiredError(err)) {
        askForOtp();
        return;
      }
      setError(err instanceof Error ? err.message : t("common:error.generic"));
      setStatus("error");
    }
  }

  function askForOtp() {
    signingAccess.current = undefined;
    setOtpCode("");
    setOtpSent(false);
    setOtpError(null);
    setStatus("otp");
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const session = (await api.createPublicSession({ token })) as {
          session_id?: string;
          otp_required?: boolean;
        };
        const sid = session.session_id;
        if (!sid) throw new Error("session_id missing");
        if (cancelled) return;
        setSessionId(sid);
        if (otpRequiredOf(session)) {
          askForOtp();
          return;
        }
        await loadView(sid, () => cancelled);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : t("common:error.generic"));
        setStatus("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, t]);

  async function requestCode() {
    if (!sessionId) return;
    setOtpBusy(true);
    setOtpError(null);
    try {
      await api.requestPublicOtp(sessionId);
      setOtpSent(true);
    } catch (err) {
      setOtpError(t(otpErrorKey(err)));
    } finally {
      setOtpBusy(false);
    }
  }

  async function verifyCode(e: FormEvent) {
    e.preventDefault();
    if (!sessionId) return;
    setOtpBusy(true);
    setOtpError(null);
    try {
      const verified = await api.verifyPublicOtp(sessionId, { otp: otpCode.trim() });
      signingAccess.current = verified.signing_access;
      setError(null);
      await loadView(sessionId);
    } catch (err) {
      setOtpError(t(otpErrorKey(err)));
    } finally {
      setOtpBusy(false);
    }
  }

  const fieldLabel = useMemo(() => {
    if (!current) return "";
    const key = `designer:field.${current.type}`;
    const translated = t(key);
    return translated === key ? current.label : translated;
  }, [current, t]);

  async function ensureSession(): Promise<string> {
    if (sessionId) return sessionId;
    const session = (await api.createPublicSession({ token })) as {
      session_id?: string;
    };
    const sid = session.session_id;
    if (!sid) throw new Error("session_id missing");
    setSessionId(sid);
    return sid;
  }

  async function complete() {
    if (!consent) {
      setError(t("field.required"));
      return;
    }
    const hasSignatureField = fields.some((f) => f.type === "signature");
    if (hasSignatureField && !signature) {
      setError(t("field.required"));
      return;
    }
    setError(null);
    try {
      const sid = await ensureSession();
      for (const field of fields) {
        if (field.id.startsWith("local-")) continue;
        const value =
          field.type === "signature"
            ? signature
            : (fieldValues[field.id] ?? (field.type === "date" ? new Date().toISOString().slice(0, 10) : ""));
        if (value) {
          await api.submitPublicField(sid, field.id, { value }, withAccess());
        }
      }
      await api.completePublicSession(
        sid,
        { consent_text: t("consent.body"), consent_version: CONSENT_VERSION },
        withAccess(),
      );
      setStatus("done");
    } catch (err) {
      await handleActionError(err);
    }
  }

  async function decline() {
    try {
      const sid = await ensureSession();
      await api.declinePublicSession(sid, { reason: declineReason }, withAccess());
      setStatus("declined");
    } catch (err) {
      await handleActionError(err);
    }
  }

  /** Erreur d'une action : OTP à refaire, déjà terminé (relit la vue), demande fermée. */
  async function handleActionError(err: unknown) {
    if (isOtpRequiredError(err)) {
      askForOtp();
      return;
    }
    if (isAlreadyDoneError(err) && sessionId) {
      await loadView(sessionId);
      return;
    }
    if (isRequestNotOpenError(err)) {
      setError(t("error.notOpen"));
      setStatus("error");
      return;
    }
    setError(err instanceof Error ? err.message : t("common:error.generic"));
    setStatus("error");
  }

  if (status === "loading") {
    return (
      <div className="gs-signer">
        <PageHeader title={t("title")} />
        <p role="status">{t("common:loading", { defaultValue: "…" })}</p>
      </div>
    );
  }

  if (status === "done") {
    return (
      <div className="gs-signer">
        <PageHeader title={t("success.completed")} />
      </div>
    );
  }

  if (status === "alreadySigned" || status === "alreadyDeclined") {
    return (
      <div className="gs-signer">
        <PageHeader
          title={t(status === "alreadySigned" ? "success.alreadySigned" : "success.alreadyDeclined")}
        />
      </div>
    );
  }

  if (status === "declined") {
    return (
      <div className="gs-signer">
        <PageHeader title={t("action.decline")} />
      </div>
    );
  }

  if (status === "otp") {
    return (
      <div className="gs-signer">
        <div className="gs-signer__bar">
          <PageHeader title={t("otp.title")} subtitle={t("title")} />
          <LanguageSwitcher />
        </div>
        <div className="gs-panel">
          <p>{t("otp.intro")}</p>
          <Button
            type="button"
            variant={otpSent ? "secondary" : "primary"}
            disabled={otpBusy}
            onClick={() => void requestCode()}
          >
            {t("otp.send")}
          </Button>
          {otpSent ? (
            <p role="status" className="gs-muted">
              {t("otp.sent")}
            </p>
          ) : null}
          <form className="gs-form" onSubmit={(e) => void verifyCode(e)} style={{ marginTop: "1rem" }}>
            <div className="gs-field">
              <label htmlFor="otp-code">{t("otp.placeholder")}</label>
              <input
                id="otp-code"
                name="otp"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value)}
              />
            </div>
            {otpError ? (
              <p className="gs-error" role="alert">
                {otpError}
              </p>
            ) : null}
            <Button type="submit" disabled={otpBusy || otpCode.trim().length === 0}>
              {t("otp.verify")}
            </Button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="gs-signer">
      <div className="gs-signer__bar">
        <PageHeader title={t("title")} subtitle={token.slice(0, 8)} />
        <LanguageSwitcher />
      </div>

      {message ? (
        <div className="gs-panel">
          <p>{message}</p>
        </div>
      ) : null}

      {sessionId ? (
        <PortalDocument
          sessionId={sessionId}
          signingAccess={signingAccess.current}
          onError={(err) => {
            // OTP à refaire : saisie du code ; autre échec : message dans le panneau.
            if (isOtpRequiredError(err)) askForOtp();
          }}
        />
      ) : null}

      <div className="gs-panel">
        <div className="gs-signer__bar">
          <Button
            type="button"
            variant="secondary"
            disabled={index <= 0}
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
          >
            {t("field.previous")}
          </Button>
          <span>
            {fieldLabel} ({index + 1}/{Math.max(fields.length, 1)})
          </span>
          <Button
            type="button"
            variant="secondary"
            disabled={index >= fields.length - 1}
            onClick={() => setIndex((i) => Math.min(fields.length - 1, i + 1))}
          >
            {t("field.next")}
          </Button>
        </div>

        {current?.type === "signature" ? (
          <SignaturePad onChange={setSignature} />
        ) : current?.type === "checkbox" ? (
          <div className="gs-consent">
            <input
              id="portal-check"
              type="checkbox"
              checked={fieldValues[current.id] === "true"}
              onChange={(e) =>
                setFieldValues((v) => ({
                  ...v,
                  [current.id]: e.target.checked ? "true" : "false",
                }))
              }
            />
            <label htmlFor="portal-check">{fieldLabel}</label>
          </div>
        ) : (
          <div className="gs-field">
            <label htmlFor="portal-input">{fieldLabel}</label>
            <input
              id="portal-input"
              name={current?.id}
              value={fieldValues[current?.id ?? ""] ?? ""}
              onChange={(e) =>
                setFieldValues((v) => ({
                  ...v,
                  [current!.id]: e.target.value,
                }))
              }
            />
          </div>
        )}
      </div>

      <div className="gs-panel">
        <h2 style={{ marginTop: 0 }}>{t("consent.title")}</h2>
        <p>{t("consent.body")}</p>
        <p className="gs-muted">{t("consent.version", { version: CONSENT_VERSION })}</p>
        <div className="gs-consent">
          <input
            id="consent-accept"
            type="checkbox"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
          />
          <label htmlFor="consent-accept">{t("consent.accept")}</label>
        </div>
        <div className="gs-field" style={{ marginTop: "1rem" }}>
          <label htmlFor="decline-reason">{t("decline.reason")}</label>
          <textarea
            id="decline-reason"
            rows={2}
            value={declineReason}
            onChange={(e) => setDeclineReason(e.target.value)}
          />
        </div>
        {error ? (
          <p className="gs-error" role="alert">
            {error}
          </p>
        ) : null}
        <div style={{ display: "flex", gap: "0.75rem", marginTop: "1rem", flexWrap: "wrap" }}>
          <Button type="button" onClick={() => void complete()}>
            {t("action.complete")}
          </Button>
          <Button type="button" variant="danger" onClick={() => void decline()}>
            {t("action.decline")}
          </Button>
        </div>
      </div>
    </div>
  );
}
