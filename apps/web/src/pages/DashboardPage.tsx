import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button, PageHeader } from "@gopaas-sign/ui";
import { api } from "../lib/api";

interface Counts {
  draft: number;
  sent: number;
  completed: number;
  declined: number;
  expired: number;
}

const MOCK_COUNTS: Counts = {
  draft: 3,
  sent: 8,
  completed: 21,
  declined: 1,
  expired: 2,
};

export function DashboardPage() {
  const { t } = useTranslation(["dashboard", "common"]);
  const navigate = useNavigate();
  const [counts, setCounts] = useState<Counts>(MOCK_COUNTS);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await api.listSignatureRequests();
        const data = Array.isArray(res.data) ? res.data : [];
        const next: Counts = {
          draft: 0,
          sent: 0,
          completed: 0,
          declined: 0,
          expired: 0,
        };
        for (const item of data) {
          if (!item || typeof item !== "object") continue;
          const status = String((item as { status?: string }).status ?? "");
          if (status in next) {
            next[status as keyof Counts] += 1;
          }
        }
        if (!cancelled && data.length > 0) setCounts(next);
      } catch {
        /* keep mock */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const cards: Array<{ key: keyof Counts; labelKey: string }> = [
    { key: "draft", labelKey: "status.draft" },
    { key: "sent", labelKey: "status.sent" },
    { key: "completed", labelKey: "status.completed" },
    { key: "declined", labelKey: "status.declined" },
    { key: "expired", labelKey: "status.expired" },
  ];

  return (
    <div>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          <Button type="button" onClick={() => navigate("/requests/new")}>
            {t("action.new_request")}
          </Button>
        }
      />
      <div className="gs-card-grid" role="list">
        {cards.map((card) => (
          <article key={card.key} className="gs-card gs-stat" role="listitem">
            <div className="gs-stat__label">{t(card.labelKey)}</div>
            <div className="gs-stat__value">{counts[card.key]}</div>
          </article>
        ))}
      </div>
    </div>
  );
}
