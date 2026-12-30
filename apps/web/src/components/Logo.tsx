type LogoProps = {
  size?: number;
  wordmark?: boolean;
  tone?: "on-light" | "on-dark";
};

export function Logo({ size = 40, wordmark = true, tone = "on-light" }: LogoProps) {
  return (
    <span className={`gs-logo gs-logo--${tone}`}>
      <svg
        className="gs-logo__mark"
        width={size}
        height={size}
        viewBox="0 0 64 64"
        aria-hidden="true"
      >
        <rect width="64" height="64" rx="14" fill="#FF6A00" />
        <text
          x="32"
          y="33.5"
          textAnchor="middle"
          dominantBaseline="central"
          fill="#ffffff"
          fontFamily='Arial Black, Impact, "Segoe UI", sans-serif'
          fontSize="34"
          fontWeight="900"
          letterSpacing="-1.6"
        >
          GP
        </text>
      </svg>
      {wordmark ? <span className="gs-logo__word">Sign</span> : null}
    </span>
  );
}
