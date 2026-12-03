"use client";

/**
 * Linked highlighting for `/compare`'s panels: one key at a time is lit, and every bar,
 * legend button and table row that carries it lights together.
 *
 * The legend buttons are the keyboard and touch control. The bar segments answer a
 * pointer only: each is a few pixels tall, and ten of them per panel would be ten tab
 * stops that say what the legend and the table already say.
 */

import { useState, type ReactNode } from "react";

import styles from "./compare.module.css";

export interface Linked<K extends string> {
  /** The lit key: what is pointed at or focused, else what is pinned. */
  active: K | null;
  pinned: K | null;
  point: (key: K | null) => void;
  pin: (key: K) => void;
}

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

/** What a table row spreads to light, and be lit by, its key. */
export function linkedRow<K extends string>(link: Linked<K>, key: K) {
  return {
    className: styles.linkedRow,
    "data-lit": link.active === key ? true : undefined,
    onMouseEnter: () => link.point(key),
    onMouseLeave: () => link.point(null),
  };
}

export interface LegendKey<K extends string> {
  key: K;
  label: string;
  /** A class that paints the swatch the same way the segment is painted. */
  swatch: string;
  /** An info button, placed beside the legend button and never inside it. */
  tip?: ReactNode;
}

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
            <span className={`legend__swatch ${item.swatch}`} aria-hidden="true" />
            {item.label}
          </button>
          {item.tip}
        </span>
      ))}
    </div>
  );
}

/** The lit key's figures in words. It holds its line when nothing is lit. */
export function Readout({ children }: { children: ReactNode }) {
  return (
    <p className={`small muted ${styles.readout}`} aria-live="polite">
      {children}
    </p>
  );
}
