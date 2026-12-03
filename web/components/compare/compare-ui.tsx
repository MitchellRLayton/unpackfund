/**
 * The pieces `/compare`'s panels share: the segment classes, the one-scale bars and the
 * signed-difference cell. Nothing here computes a figure; `compare-metrics.ts` does.
 */

import type { CountryTier } from "@/lib/country-tier";
import type { DiversificationBand } from "@/lib/effective-holdings-view";
import { deltaInkClass, formatPct1, formatSignedDelta, isPpZero } from "@/lib/format";
import { SIZE_BAND_SEGMENT } from "@/lib/size-split";
import type { SizeBand } from "@/lib/types";

import styles from "./compare.module.css";
import type { Linked } from "./linked";

export const TIER_SEGMENT: Record<CountryTier, string> = {
  US: "bar__seg--us",
  DM: "bar__seg--dm",
  EM: "bar__seg--em",
};

/**
 * Standardized five-hue Company size segment classes from `app/globals.css`
 * (`--band-giant` … `--band-micro`), shared across `/x`, `/compare`, and `/f/*`
 * (operator standardized `/compare` back onto the DESIGN.md band palette on 2026-12-03).
 */
export const BAND_SEGMENT: Record<SizeBand, string> = SIZE_BAND_SEGMENT;

/** Unplaced weight above this is money worth a line; below it, float noise. */
export const NEGLIGIBLE = 0.00005;

export interface BarSegment<K extends string = string> {
  key: K;
  weight: number;
  /** A segment class, or `color` for a segment with no class of its own. */
  className?: string;
  color?: string;
}

/**
 * One stacked bar. `total` is the weight the full width stands for, and `description`
 * reads every figure aloud, so colour is never the only carrier. With `link`, pointing at
 * a segment lights its key everywhere the panel shows it.
 */
export function StackedBar<K extends string>({
  description,
  segments,
  total = 1,
  link,
}: {
  description: string;
  segments: ReadonlyArray<BarSegment<K>>;
  total?: number;
  link?: Linked<K>;
}) {
  // A linked bar draws only what has weight, so no empty segment leaves a hairline.
  const drawn = link ? segments.filter((segment) => segment.weight > 0) : segments;
  return (
    <div
      className={link ? `bar bar--tall ${styles.linkedBar}` : "bar bar--tall"}
      role="img"
      aria-label={description}
    >
      {drawn.map((segment) => (
        <span
          key={segment.key}
          className={["bar__seg", segment.className, link ? styles.linkedSeg : null]
            .filter(Boolean)
            .join(" ")}
          style={{
            width: `${total > 0 ? (Math.max(0, segment.weight) / total) * 100 : 0}%`,
            background: segment.color,
          }}
          data-key={link ? segment.key : undefined}
          data-lit={link && link.active === segment.key ? true : undefined}
          data-dim={link && link.active && link.active !== segment.key ? true : undefined}
          onMouseEnter={link ? () => link.point(segment.key) : undefined}
          onMouseLeave={link ? () => link.point(null) : undefined}
          onClick={link ? () => link.pin(segment.key) : undefined}
        />
      ))}
    </div>
  );
}

/** A named bar in a column of bars that share one scale. */
export function BarRow<K extends string>({
  label,
  description,
  segments,
  total,
  link,
}: {
  label: string;
  description: string;
  segments: ReadonlyArray<BarSegment<K>>;
  total?: number;
  link?: Linked<K>;
}) {
  return (
    <div className={styles.barRow}>
      <span className={styles.barLabel} title={label}>
        {label}
      </span>
      <StackedBar
        description={description}
        segments={segments}
        total={total}
        link={link}
      />
    </div>
  );
}

export function ScaleRow({ max = 1 }: { max?: number }) {
  const scaled = max > 1 + NEGLIGIBLE;
  return (
    <div className={styles.scaleRow} aria-hidden="true">
      <span />
      <div className={styles.barScale}>
        <span>0%</span>
        <span>{scaled ? formatPct1(max / 2) : "50%"}</span>
        <span>{scaled ? formatPct1(max) : "100%"}</span>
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

/**
 * A state the page is in, said in words with its icon.
 *
 * `role` is opt-in and defaults to no role at all: a Notice rendered as part of the page's
 * standing answer is read in place, while one that appears *because of an action* (a paste
 * that was refused) has to be announced — `alert` for a refusal, `status` for a
 * confirmation. Leaving the default alone keeps every existing caller's markup identical.
 */
export function Notice({
  title,
  body,
  tone = "alert",
  role,
}: {
  title: string;
  body: string;
  tone?: "alert" | "quiet";
  role?: "status" | "alert";
}) {
  return (
    <div
      className={tone === "alert" ? "notice notice--alert" : "notice notice--quiet"}
      role={role}
    >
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
