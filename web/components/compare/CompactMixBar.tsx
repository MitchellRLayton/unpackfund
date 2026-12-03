"use client";

import type { ReactNode } from "react";

import type { FundWeight } from "@/lib/types";

import styles from "./compare.module.css";
import { mixLabels } from "./compare-metrics";

/** `VTI 60% + VOO as VFIAX 40%`, in the order the visitor typed. */
function recipe(entries: readonly FundWeight[]): string {
  return entries
    .map(({ ticker, weight_bp, cls }) => {
      const name = cls ? `${ticker} as ${cls}` : ticker;
      return `${name} ${Number((weight_bp / 100).toFixed(2))}%`;
    })
    .join(" + ");
}

function Pill({
  side,
  label,
  entries,
  color,
}: {
  side: string;
  label: string;
  entries: readonly FundWeight[];
  color: string;
}) {
  return (
    <span className={styles.mixSide}>
      <span className={styles.dot} style={{ background: color }} aria-hidden="true" />
      {/* The side by name, for a reader who cannot see which pill comes first. */}
      {label === side ? null : <span className="visually-hidden">{side}: </span>}
      <strong>{label}</strong>
      <span className="small muted">({recipe(entries)})</span>
    </span>
  );
}

/**
 * Two whole mixes, said in one line. The builders are a click away rather than the first
 * screen, because once both sides are whole the answer is what the page is for.
 */
export function CompactMixBar({
  a,
  b,
  onSwap,
  editing,
  editorId,
  onToggleEdit,
  children,
}: {
  a: readonly FundWeight[];
  b: readonly FundWeight[];
  onSwap: () => void;
  editing: boolean;
  editorId: string;
  /** Absent while something needs the builders, which then cannot be folded. */
  onToggleEdit?: () => void;
  /** The share control, when there is no top bar to hold it. */
  children?: ReactNode;
}) {
  const [labelA, labelB] = mixLabels(a, b);
  return (
    <div className={styles.mixBar}>
      <p className={styles.mixSides}>
        <Pill side="Mix A" label={labelA} entries={a} color="var(--fund-1)" />
        <span className="muted">vs</span>
        <Pill side="Mix B" label={labelB} entries={b} color="var(--fund-2)" />
      </p>
      <div className="row">
        <button type="button" className="btn btn--sm" onClick={onSwap}>
          Swap
        </button>
        {onToggleEdit ? (
          <button
            type="button"
            className="btn btn--sm"
            aria-expanded={editing}
            aria-controls={editing ? editorId : undefined}
            onClick={onToggleEdit}
          >
            {editing ? "Hide mix editor" : "Edit mixes"}
          </button>
        ) : null}
        {children}
      </div>
    </div>
  );
}
