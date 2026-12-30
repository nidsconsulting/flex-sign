import { Link, NavLink, Outlet } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Button } from "@gopaas-sign/ui";
import { useAuth } from "../lib/auth";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { Logo } from "./Logo";
import { OrgSwitcher } from "./OrgSwitcher";

const links = [
  { to: "/", key: "nav.dashboard", end: true },
  { to: "/documents", key: "nav.documents" },
  { to: "/templates", key: "nav.templates" },
  { to: "/requests/new", key: "nav.requests" },
  { to: "/admin", key: "nav.admin" },
] as const;

export function AppShell() {
  const { t } = useTranslation("common");
  const { logout } = useAuth();

  return (
    <div className="gs-shell">
      <aside className="gs-sidebar" aria-label={t("app.name")}>
        <Link to="/" className="gs-logo gs-logo--on-dark" aria-label={t("app.name")}>
          <Logo size={36} tone="on-dark" />
        </Link>
        <nav className="gs-nav">
          {links.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              end={"end" in link ? link.end : false}
            >
              {t(link.key)}
            </NavLink>
          ))}
        </nav>
        <Button variant="ghost" onClick={() => void logout()}>
          {t("nav.logout")}
        </Button>
      </aside>
      <div className="gs-main">
        <div className="gs-topbar">
          <OrgSwitcher />
          <LanguageSwitcher />
        </div>
        <Outlet />
      </div>
    </div>
  );
}
