import type { ReactNode } from "react";

export interface PageHeaderProps {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}

export function PageHeader({ title, subtitle, actions }: PageHeaderProps) {
  return (
    <header className="gs-page-header">
      <div className="gs-page-header__text">
        <h1 className="gs-page-header__title">{title}</h1>
        {subtitle ? <p className="gs-page-header__subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="gs-page-header__actions">{actions}</div> : null}
    </header>
  );
}
