"use client";

/**
 * Shared linked highlighting and stacked discrete bars for panels across `/`, `/compare`,
 * and `/design`: one key at a time is lit, and every bar segment, legend button, and
 * table row that carries it lights together.
 *
 * The legend buttons are the keyboard and touch control. The bar segments answer a
 * pointer only: each is a few pixels tall, and repeating focus stops on every sliver
 * would duplicate what the legend and the table already expose.
 */

import { useState, type ReactNode } from "react";

import styles from "./linked.module.css";

export interface Linked<K extends string> {
  /** The lit key: what is pointed at or focused, else what is pinned. */
  active: K | null;
  pinned: K | null;
  point: (key: K | null) => void;
  pin: (key: K) => void;
}

/** Shared hover/focus/click-pin state connecting bars, legends, and table rows. */
export function useLinked<K extends string>(): Linked<K> {
  const [pointed, setPointed] = useState<K | null>(null);
  const [pinned, setPinned] = useState<K | null>(null);
  return {
    active: pointed ?? pinned,
    pinned,
    point: setPointed,
    pin: (key) => {
      // Letting go of a pin lets go of the pointer too, or a tap would leave the key lit.
      setPointed(null);
      setPinned((current) => (current === key ? null : key));
    },
  };
}

/** Props a table row spreads to light, and be lit by, its key. */
export function linkedRow<K extends string>(link: Linked<K>, key: K) {
  return {
    className: styles.linkedRow,
    "data-lit": link.active === key ? true : undefined,
    onMouseEnter: () => link.point(key),
    onMouseLeave: () => link.point(null),
  };
}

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

/** Legend swatch matching the segment's class or inline colour. */
export function Swatch({ className, color }: { className?: string; color?: string }) {
  return (
    <span
      className={className ? `legend__swatch ${className}` : "legend__swatch"}
      style={color ? { background: color } : undefined}
      aria-hidden="true"
    />
  );
}

/** Wraps a row label alongside a swatch cleanly inside `<th scope="row">`. */
export function RowKey({ children }: { children: ReactNode }) {
  return <span className={styles.rowKey}>{children}</span>;
}

export interface LegendKey<K extends string> {
  key: K;
  label: string;
  /** A class that paints the swatch the same way the segment is painted. */
  swatch: string;
  /** An info button, placed beside the legend button and never inside it. */
  tip?: ReactNode;
}

/** Interactive legend pills that mirror pointer hover, keyboard focus, and click pin. */
export function LinkedLegend<K extends string>({
  label,
  items,
  link,
}: {
  label: string;
  items: readonly LegendKey<K>[];
  link: Linked<K>;
}) {
  return (
    <div className="legend" role="group" aria-label={label}>
      {items.map((item) => (
        <span key={item.key} className="legend__item">
          <button
            type="button"
            className={styles.legendButton}
            aria-pressed={link.pinned === item.key}
            data-lit={link.active === item.key ? true : undefined}
            onMouseEnter={() => link.point(item.key)}
            onMouseLeave={() => link.point(null)}
            onFocus={() => link.point(item.key)}
            onBlur={() => link.point(null)}
            onClick={() => link.pin(item.key)}
          >
            <Swatch className={item.swatch} />
            {item.label}
          </button>
          {item.tip}
        </span>
      ))}
    </div>
  );
}

/** Fixed-height polite readout displaying the active key's numbers in words. */
export function Readout({ children }: { children: ReactNode }) {
  return (
    <p className={`small muted ${styles.readout}`} aria-live="polite">
      {children}
    </p>
  );
}
