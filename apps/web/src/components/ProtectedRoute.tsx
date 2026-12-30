import { Navigate, Outlet, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useAuth } from "../lib/auth";
import { mfaPath } from "../lib/mfa";

export function ProtectedRoute() {
  const { user, loading, mfaStatus } = useAuth();
  const location = useLocation();
  const { t } = useTranslation("common");

  if (loading) {
    return <p className="gs-muted" role="status">{t("loading")}</p>;
  }

  if (!user) {
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  // Code MFA à saisir ou enrôlement obligatoire : rien d'autre n'est accessible.
  if (mfaStatus !== "ok") {
    return <Navigate to={mfaPath(mfaStatus)} replace />;
  }

  return <Outlet />;
}
