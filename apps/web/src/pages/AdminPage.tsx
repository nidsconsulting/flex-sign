import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button, PageHeader } from "@gopaas-sign/ui";
import { api } from "../lib/api";

type Tab = "members" | "api_keys" | "webhooks" | "settings";

export function AdminPage() {
  const { t } = useTranslation(["admin", "common"]);
  const [tab, setTab] = useState<Tab>("members");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhooks, setWebhooks] = useState<Array<{ id: string; url: string }>>([]);
  const [locale, setLocale] = useState("fr");
  const [retention, setRetention] = useState("24");
  const [otpRequired, setOtpRequired] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await api.listWebhookEndpoints();
        const data = Array.isArray(res.data) ? res.data : [];
        if (cancelled) return;
        setWebhooks(
          data
            .map((item) => {
              if (!item || typeof item !== "object") return null;
              const o = item as Record<string, unknown>;
              if (typeof o.id !== "string") return null;
              return { id: o.id, url: typeof o.url === "string" ? o.url : "" };
            })
            .filter((x): x is { id: string; url: string } => Boolean(x)),
        );
      } catch {
        /* empty */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function createWebhook(e: FormEvent) {
    e.preventDefault();
    try {
      const res = (await api.createWebhookEndpoint({ url: webhookUrl })) as {
        id?: string;
        url?: string;
      };
      setWebhooks((prev) => [
        { id: res.id ?? `wh-${Date.now()}`, url: res.url ?? webhookUrl },
        ...prev,
      ]);
      setWebhookUrl("");
    } catch {
      setWebhooks((prev) => [{ id: `wh-${Date.now()}`, url: webhookUrl }, ...prev]);
      setWebhookUrl("");
    }
  }

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "members", label: t("members.title") },
    { id: "api_keys", label: t("api_keys.title") },
    { id: "webhooks", label: t("webhooks.title") },
    { id: "settings", label: t("org.settings") },
  ];

  return (
    <div>
      <PageHeader title={t("title")} />
      <div className="gs-tabs" role="tablist" aria-label={t("title")}>
        {tabs.map((item) => (
          <Button
            key={item.id}
            type="button"
            variant="ghost"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </Button>
        ))}
      </div>

      {tab === "members" ? (
        <div className="gs-panel" role="tabpanel">
          <Button type="button">{t("members.invite")}</Button>
          <table className="gs-table" style={{ marginTop: "1rem" }}>
            <thead>
              <tr>
                <th scope="col">{t("members.role")}</th>
                <th scope="col">{t("role.owner")}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{t("role.owner")}</td>
                <td>owner@example.com</td>
              </tr>
              <tr>
                <td>{t("role.member")}</td>
                <td>member@example.com</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "api_keys" ? (
        <div className="gs-panel" role="tabpanel">
          <Button type="button">{t("api_keys.create")}</Button>
          <p className="gs-muted" style={{ marginTop: "1rem" }}>
            {t("common:empty")}
          </p>
        </div>
      ) : null}

      {tab === "webhooks" ? (
        <div className="gs-panel" role="tabpanel">
          <form className="gs-form" onSubmit={createWebhook}>
            <div className="gs-field">
              <label htmlFor="webhook-url">{t("webhooks.url")}</label>
              <input
                id="webhook-url"
                type="url"
                required
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
              />
            </div>
            <Button type="submit">{t("common:action.create")}</Button>
          </form>
          <table className="gs-table" style={{ marginTop: "1rem" }}>
            <thead>
              <tr>
                <th scope="col">{t("webhooks.url")}</th>
                <th scope="col" />
              </tr>
            </thead>
            <tbody>
              {webhooks.map((wh) => (
                <tr key={wh.id}>
                  <td>{wh.url}</td>
                  <td>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => void api.rotateWebhookSecret(wh.id)}
                    >
                      {t("webhooks.rotate")}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "settings" ? (
        <div className="gs-panel" role="tabpanel">
          <form
            className="gs-form"
            onSubmit={(e) => {
              e.preventDefault();
            }}
          >
            <div className="gs-field">
              <label htmlFor="org-locale">{t("org.locale")}</label>
              <select
                id="org-locale"
                value={locale}
                onChange={(e) => setLocale(e.target.value)}
              >
                {["fr", "en", "de", "pt", "it", "es", "el"].map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
            <div className="gs-field">
              <label htmlFor="org-retention">{t("org.retention")}</label>
              <input
                id="org-retention"
                type="number"
                min={1}
                value={retention}
                onChange={(e) => setRetention(e.target.value)}
              />
            </div>
            <div className="gs-consent">
              <input
                id="org-otp"
                type="checkbox"
                checked={otpRequired}
                onChange={(e) => setOtpRequired(e.target.checked)}
              />
              <label htmlFor="org-otp">{t("org.otp_required")}</label>
            </div>
            <Button type="submit">{t("common:action.save")}</Button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
