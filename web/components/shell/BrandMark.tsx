/**
 * UnpackFund brand mark — Forest & Emerald Stacked Cascade.
 *
 * Kept inline as an SVG so it renders crisply in light and dark mode with zero
 * extra network requests and matches the favicon and generated fund-page markup.
 */
export function BrandMark({
  className,
  size = 24,
}: {
  className?: string;
  size?: number;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <rect x="3" y="3" width="28" height="28" rx="6" fill="#064E3B" />
      <rect x="18" y="18" width="28" height="28" rx="6" fill="#10B981" />
      <rect
        x="33"
        y="33"
        width="28"
        height="28"
        rx="6"
        fill="#FFFFFF"
        stroke="#064E3B"
        strokeWidth="2.5"
      />
    </svg>
  );
}
