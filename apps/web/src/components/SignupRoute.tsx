import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { Logo } from "./Logo";
import { RegisterPage } from "../pages/RegisterPage";
import { useSignupEnabled } from "../lib/signup";

export function SignupRoute() {
  const { t } = useTranslation(["auth"]);
  const enabled = useSignupEnabled();
  if (enabled === null) return null;
  if (enabled) return <RegisterPage />;
  return (
    <div className="gs-auth">
      <div className="gs-panel gs-auth__card">
        <Logo />
        <p role="alert">{t("signupDisabled")}</p>
        <p style={{ marginTop: "1rem" }}>
          <Link to="/login">{t("login.title")}</Link>
        </p>
      </div>
    </div>
  );
}
