import { useTranslation } from "react-i18next";
import { supportedLocales } from "../i18n";

export function LanguageSwitcher() {
  const { t, i18n } = useTranslation("common");
  const current = i18n.language;

  return (
    <div className="gs-field" style={{ minWidth: 140 }}>
      <label htmlFor="locale-switcher">{t("locale.label")}</label>
      <select
        id="locale-switcher"
        value={current}
        onChange={(e) => {
          void i18n.changeLanguage(e.target.value);
        }}
      >
        {supportedLocales.map((locale) => (
          <option key={locale} value={locale}>
            {locale.toUpperCase()}
          </option>
        ))}
      </select>
    </div>
  );
}
