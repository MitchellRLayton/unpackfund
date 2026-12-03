"use client";

import { displayName } from "@/lib/provider-name";
import {
  coverageBand,
  coverageChip,
  formatCount,
  formatDateLong,
  formatWeightBp,
} from "@/lib/format";
import { MAX_HOLDINGS, type Tally } from "@/lib/holdings";
import type { Catalogue, FundWeight, ReleaseDescriptor } from "@/lib/types";
import type { LoadState } from "@/lib/use-release";

import { AddFundForm } from "./AddFundForm";
import { AmountField } from "./AmountField";
import styles from "./compare.module.css";
import { PasteFundList } from "./PasteFundList";
import { isSplitEvenly } from "./sides";

/**
 * One mix: its funds, their shares, and the two buttons that make it whole.
 *
 * Both sides of the page are this component, which is the point — the add field,
 * the amount field and the 100% meter behave identically on either side, so there
 * is no "first" and "second" column to learn. The side is passed in as a label and
 * a set of callbacks; nothing in here knows whether it is A or B.
 *
 * The meter is `tallyOf`, the same function that prints the sentence above it and
 * that the comparison's own gate reads, so a side can never look complete here and
 * be incomplete to the answer.
 */
export function MixColumn({
  headingId,
  label,
  entries,
  tally,
  names,
  coverage,
  asOfs,
  present,
  catalog,
  release,
  catalogue,
  catalogueState,
  tickersState,
  onNeedNames,
  onAdd,
  onPaste,
  onRemove,
  onWeight,
  onScale,
  onSplit,
  onClear,
}: {
  headingId: string;
  label: string;
  entries: FundWeight[];
  tally: Tally;
  names: Map<string, string>;
  coverage: Map<string, number>;
  asOfs?: Map<string, string>;
  present: string[];
  catalog: string[];
  release: LoadState<ReleaseDescriptor>;
  catalogue: Catalogue | null;
  catalogueState: LoadState<Catalogue>;
  /** The ticker list's own state: the paste box waits for it rather than refusing. */
  tickersState: LoadState<string[]>;
  onNeedNames: () => void;
  onAdd: (ticker: string, cls?: string) => void;
  /** One atomic write of a pasted list, resolved against the release already. */
  onPaste: (additions: FundWeight[]) => void;
  onRemove: (ticker: string) => void;
  onWeight: (ticker: string, weightBp: number) => void;
  onScale: () => void;
  onSplit: () => void;
  onClear: () => void;
}) {
  return (
    <section className={`panel ${styles.column}`} aria-labelledby={headingId}>
      <div className="panel__head">
        <h2 className="subtitle" id={headingId}>
          {label}
        </h2>
        <span className="chip">
          {entries.length === 1 ? "1 fund" : `${formatCount(entries.length)} funds`}
        </span>
      </div>

      <div className="panel__body stack stack--tight">
        {/* The same validator the Portfolio page's holdings form uses, because it is
         * the same question: is this list a whole? `--whole` is the royal blue the
         * operator approved for exactly 100%, and `--alert` red is for a side that is
         * short *or* over — the bar's width is clamped either way, so the direction is
         * carried by the ink and by the sentence, never by an overflowing bar. The
         * sentence takes the same pair of inks the builder's gate does, so the two
         * pages cannot disagree about what "fully allocated" looks like. */}
        <div className="meter">
          <span className="meter__track" aria-hidden="true">
            <span
              className={
                tally.complete ? "meter__fill meter__fill--whole" : "meter__fill"
              }
              style={{ width: `${Math.min(100, tally.total / 100)}%` }}
            />
          </span>
          <span className="meter__label" role="status">
            <span>Total {formatWeightBp(tally.total)}</span>
            <span
              className={
                tally.complete
                  ? "tally__gate tally__gate--open"
                  : "tally__gate tally__gate--locked"
              }
            >
              {tally.sentence}
            </span>
          </span>
        </div>

        {entries.length === 0 ? (
          <p className="small muted">No funds on this side yet.</p>
        ) : (
          <ul className={styles.holdings}>
            {entries.map((entry) => {
              const coveragePct = coverage.get(entry.ticker);
              const band = coveragePct === undefined ? "full" : coverageBand(coveragePct);
              const asOf = asOfs?.get(entry.ticker);
              return (
                <li key={entry.ticker} className={styles.holding}>
                  <span className={`mono ${styles.ticker}`}>{entry.ticker}</span>
                  <span className={styles.fundName}>
                    {displayName(names.get(entry.ticker) ?? "")}
                  </span>
                  {/* Its own item, never inside the name: that one is cut with an ellipsis,
                      and the class typed is what the fee is read for. */}
                  {entry.cls ? (
                    <span className={styles.asOf}>Entered as {entry.cls}</span>
                  ) : null}
                  {asOf ? (
                    <span className={styles.asOf}>{formatDateLong(asOf)}</span>
                  ) : null}
                  {band !== "full" && coveragePct !== undefined ? (
                    <span
                      className={
                        band === "none" ? "chip chip--none" : "chip chip--partial"
                      }
                    >
                      {coverageChip(coveragePct)}
                    </span>
                  ) : null}
                  <AmountField
                    label={`Weight of ${entry.ticker} in ${label}`}
                    weightBp={entry.weight_bp}
                    onChange={(weightBp) => onWeight(entry.ticker, weightBp)}
                  />
                  <button
                    type="button"
                    className="btn btn--icon btn--sm"
                    aria-label={`Remove ${entry.ticker} from ${label}`}
                    onClick={() => onRemove(entry.ticker)}
                  >
                    ×
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {entries.length > 0 ? (
          <div className={styles.actions}>
            <button
              type="button"
              className="btn btn--sm"
              onClick={onScale}
              disabled={tally.complete}
            >
              Scale to 100%
            </button>
            <button
              type="button"
              className="btn btn--sm"
              onClick={onSplit}
              disabled={isSplitEvenly(entries)}
            >
              Split equally
            </button>
            <button type="button" className="btn btn--sm btn--quiet" onClick={onClear}>
              Clear {label}
            </button>
          </div>
        ) : null}

        <AddFundForm
          label={label}
          present={present}
          catalog={catalog}
          release={release}
          catalogue={catalogue}
          catalogueState={catalogueState}
          full={entries.length >= MAX_HOLDINGS}
          onAdd={onAdd}
          onNeedNames={onNeedNames}
        />

        {/* The Portfolio page's own paste workflow, for this side. It sits below the add
         * field because it is the same gesture at a larger scale: the field is for one
         * fund, the box is for the list a visitor already has. */}
        <PasteFundList
          label={label}
          entriesCount={entries.length}
          present={present}
          catalog={catalog}
          release={release}
          tickersState={tickersState}
          full={entries.length >= MAX_HOLDINGS}
          onPaste={onPaste}
        />
      </div>
    </section>
  );
}
