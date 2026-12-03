/**
 * The pieces `/compare`'s panels share: the segment classes, the one-scale bars and the
 * signed-difference cell. Nothing here computes a figure; `compare-metrics.ts` does.
 */

import type { CountryTier } from "@/lib/country-tier";
import type { DiversificationBand } from "@/lib/effective-holdings-view";
import { deltaInkClass, formatSignedDelta, isPpZero } from "@/lib/format";
import type { SizeBand } from "@/lib/types";

import styles from "./compare.module.css";

export const TIER_SEGMENT: Record<CountryTier, string> = {
  US: "bar__seg--us",
  DM: "bar__seg--dm",
  EM: "bar__seg--em",
};

export const BAND_SEGMENT: Record<SizeBand, string> = {
  giant: "bar__seg--band-giant",
  large: "bar__seg--band-large",
  mid: "bar__seg--band-mid",
  small: "bar__seg--band-small",
  micro: "bar__seg--band-micro",
};

/** Unplaced weight above this is money worth a line; below it, float noise. */
export const NEGLIGIBLE = 0.00005;

export interface BarSegment {
  key: string;
  weight: number;
  /** A `bar__seg--*` modifier, or `color` for a segment with no class of its own. */
  className?: string;
  color?: string;
}

/**
 * One stacked bar. `total` is the weight the full width stands for, and `description`
 * reads every figure aloud, so colour is never the only carrier.
 */
export function StackedBar({
  description,
  segments,
  total = 1,
}: {
  description: string;
  segments: readonly BarSegment[];
  total?: number;
}) {
  return (
    <div className="bar bar--tall" role="img" aria-label={description}>
      {segments.map((segment) => (
        <span
          key={segment.key}
          className={segment.className ? `bar__seg ${segment.className}` : "bar__seg"}
          style={{
            width: `${total > 0 ? (Math.max(0, segment.weight) / total) * 100 : 0}%`,
            background: segment.color,
          }}
        />
      ))}
    </div>
  );
}

/** A named bar in a column of bars that share one scale. */
export function BarRow({
  label,
  description,
  segments,
  total,
}: {
  label: string;
  description: string;
  segments: readonly BarSegment[];
  total?: number;
}) {
  return (
    <div className={styles.barRow}>
      <span className={styles.barLabel} title={label}>
        {label}
      </span>
      <StackedBar description={description} segments={segments} total={total} />
    </div>
  );
}

export function ScaleRow() {
  return (
    <div className={styles.scaleRow} aria-hidden="true">
      <span />
      <div className={styles.barScale}>
        <span>0%</span>
        <span>50%</span>
        <span>100%</span>
      </div>
    </div>
  );
}

export function Swatch({ className, color }: { className?: string; color?: string }) {
  return (
    <span
      className={className ? `legend__swatch ${className}` : "legend__swatch"}
      style={color ? { background: color } : undefined}
      aria-hidden="true"
    />
  );
}

/** The single-company risk band's colour; the band's name is always printed too. */
export function RiskDot({ band }: { band: DiversificationBand | null }) {
  return band ? (
    <span className={styles.riskDot} data-band={band.key} aria-hidden="true" />
  ) : null;
}

/** A signed difference in points; a flat zero carries no ink. */
export function Delta({ value }: { value: number }) {
  return (
    <span className={deltaInkClass(isPpZero(value) ? 0 : value)}>
      {formatSignedDelta(value)}
    </span>
  );
}

/** `A − B`, or a dash when either side has no figure. */
export function DeltaCell({ a, b }: { a: number | null; b: number | null }) {
  if (a === null || b === null) return <td className="num muted">—</td>;
  return (
    <td className="num">
      <Delta value={a - b} />
    </td>
  );
}

/** A state the page is in, said in words with its icon. */
export function Notice({
  title,
  body,
  tone = "alert",
}: {
  title: string;
  body: string;
  tone?: "alert" | "quiet";
}) {
  return (
    <div className={tone === "alert" ? "notice notice--alert" : "notice notice--quiet"}>
      <p className="notice__icon" aria-hidden="true">
        {tone === "alert" ? "!" : "·"}
      </p>
      <div className="stack stack--tight">
        <p>
          <strong>{title}</strong>
        </p>
        <p className="small">{body}</p>
      </div>
    </div>
  );
}
