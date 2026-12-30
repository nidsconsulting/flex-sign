import { useTranslation } from "react-i18next";
import { useAuth } from "../lib/auth";

export function OrgSwitcher() {
  const { t } = useTranslation("common");
  const { organizations, currentOrgId, setCurrentOrgId } = useAuth();

  if (organizations.length === 0) {
    return (
      <div className="gs-field" style={{ minWidth: 160 }}>
        <label htmlFor="org-switcher">{t("org.switcher")}</label>
        <select id="org-switcher" disabled value="">
          <option value="">—</option>
        </select>
      </div>
    );
  }

  return (
    <div className="gs-field" style={{ minWidth: 180 }}>
      <label htmlFor="org-switcher">{t("org.switcher")}</label>
      <select
        id="org-switcher"
        value={currentOrgId ?? ""}
        onChange={(e) => setCurrentOrgId(e.target.value)}
      >
        {organizations.map((org) => (
          <option key={org.id} value={org.id}>
            {org.name}
          </option>
        ))}
      </select>
    </div>
  );
}
