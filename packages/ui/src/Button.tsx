import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "danger" | "ghost";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  children: ReactNode;
}

const variantClass: Record<ButtonVariant, string> = {
  primary: "gs-btn gs-btn--primary",
  secondary: "gs-btn gs-btn--secondary",
  danger: "gs-btn gs-btn--danger",
  ghost: "gs-btn gs-btn--ghost",
};

export function Button({
  variant = "primary",
  children,
  className,
  type = "button",
  ...rest
}: ButtonProps) {
  const classes = [variantClass[variant], className].filter(Boolean).join(" ");
  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}
