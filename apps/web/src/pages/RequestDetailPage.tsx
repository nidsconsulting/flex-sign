import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@gopaas-sign/ui";
import { api } from "../lib/api";

interface TimelineEvent {
  id: string;
  label: string;
  at: string;
}

export function RequestDetailPage() {
  const { id = "" } = useParams();
  const { t } = useTranslation(["common", "dashboard"]);
  const [status, setStatus] = useState("draft");
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = (await api.getSignatureRequest(id)) as {
          status?: string;
          timeline?: Array<{ id?: string; type?: string; at?: string }>;
          created_at?: string;
        };
        if (cancelled) return;
        setStatus(res.status ?? "draft");
        if (Array.isArray(res.timeline) && res.timeline.length > 0) {
          setEvents(
            res.timeline.map((ev, idx) => ({
              id: ev.id ?? String(idx),
              label: ev.type ?? "event",
              at: ev.at ?? "",
            })),
          );
        } else {
          setEvents([
            {
              id: "created",
              label: t("dashboard:status.draft"),
              at: res.created_at ?? new Date().toISOString(),
            },
          ]);
        }
      } catch {
        if (!cancelled) {
          setStatus("draft");
          setEvents([
            {
              id: "created",
              label: t("dashboard:status.draft"),
              at: new Date().toISOString(),
            },
          ]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, t]);

  const statusKey = `dashboard:status.${status}`;

  return (
    <div>
      <PageHeader
        title={`${t("nav.requests")} · ${id}`}
        subtitle={t(statusKey, { defaultValue: status })}
      />
      <div className="gs-panel">
        <h2 style={{ marginTop: 0 }}>{t("requests.detail.timeline")}</h2>
        {loading ? (
          <p className="gs-muted" role="status">
            {t("loading")}
          </p>
        ) : (
          <ol className="gs-timeline">
            {events.map((ev) => (
              <li key={ev.id}>
                <span className="gs-timeline__dot" aria-hidden="true" />
                <div>
                  <div>{ev.label}</div>
                  <div className="gs-muted">{ev.at}</div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
