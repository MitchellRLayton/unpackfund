"use client";

/**
 * The Overlap lens's sections: three summary cards, the closed "How to read overlap"
 * note, the filterable pair table and the closing "Most stacked companies" table.
 *
 * The shapes were chosen by the operator from a three-variant prototype (variant A, plus
 * the stacked-companies table from variant C at the end of the lens). Every figure is
 * computed upstream from the ledger the workspace already holds; this file only lays it
 * out, and it describes what funds share without saying what a reader should do.
 */

import Link from "next/link";
import { useState, type ReactNode } from "react";

import { TableScroll } from "@/components/TableScroll";
import {
  effectiveWords,
  type EffectiveHoldingsView,
} from "@/lib/effective-holdings-view";
import {
  coverageBand,
  coverageChip,
  formatCount,
  formatFeePct,
  formatShare,
} from "@/lib/format";

import { CellNote, LensSection } from "./lens-chrome";
import { MARKET_LONG } from "./lens-math";
import styles from "./OverlapLens.module.css";
import {
  HIGH_OVERLAP_MIN,
  OVERLAP_BANDS,
  type OverlapBand,
  type OverlapPair,
  type StackedCompany,
} from "./overlap-view";

/** What the table prints about a pair, beyond the numbers. */
export interface PairLine {
  a: string;
  b: string;
  coverageAPct: number | null;
  coverageBPct: number | null;
  /** The qualifier or the reason, in the words the band system uses. */
  note: string | null;
}

export interface OverlapSectionsView {
  slots: ReadonlyMap<string, number>;
  /** Every pair, largest overlap first, withheld pairs last. */
  pairs: OverlapPair<PairLine>[];
  /** The pairs that have numbers. */
  computed: OverlapPair<PairLine>[];
  sameMarketAscending: OverlapPair<PairLine>[];
  stacked: StackedCompany[];
  breadth: EffectiveHoldingsView;
}

/* ------------------------------------------------------------------------- */
/* Small pieces                                                              */
/* ------------------------------------------------------------------------- */

function BandTag({ band, gloss = false }: { band: OverlapBand; gloss?: boolean }) {
  return (
    <span className={styles.bandTag}>
      <span
        className={styles.dot}
        style={{ background: band.token }}
        aria-hidden="true"
      />
      {band.label}
      {gloss ? <span className="muted"> · {band.gloss.toLowerCase()}</span> : null}
    </span>
  );
}

function OverlapMeter({ value, band }: { value: number; band: OverlapBand }) {
  return (
    <span className={styles.meter}>
      <span className="rowbar" aria-hidden="true">
        <span
          className="rowbar__fill"
          style={{ width: `${Math.min(100, value * 100)}%`, background: band.token }}
        />
      </span>
      <span className="num">{formatShare(value)}</span>
    </span>
  );
}

function FundName({
  ticker,
  slots,
}: {
  ticker: string;
  slots: ReadonlyMap<string, number>;
}) {
  const slot = slots.get(ticker);
  return (
    <span className={styles.fund}>
      <span
        className={styles.dot}
        style={{
          background: slot === undefined ? "var(--graphite)" : `var(--fund-${slot})`,
        }}
        aria-hidden="true"
      />
      <span className="mono">{ticker}</span>
    </span>
  );
}

function PairName({
  pair,
  slots,
}: {
  pair: OverlapPair<PairLine>;
  slots: ReadonlyMap<string, number>;
}) {
  return (
    <span className={styles.pairName}>
      <FundName ticker={pair.row.a} slots={slots} />
      <span className="muted" aria-label="and">
        ↔
      </span>
      <FundName ticker={pair.row.b} slots={slots} />
    </span>
  );
}

/** Where the two funds' money sits, in words: a fact about each fund, never a verdict. */
export function marketWords(pair: OverlapPair<PairLine>): string {
  const { marketA, marketB } = pair;
  if (marketA === null || marketB === null) return "Market not placed";
  if (pair.sameMarket) return `Same market: both mostly ${MARKET_LONG[marketA.tier]}`;
  return `${pair.row.a} mostly ${MARKET_LONG[marketA.tier]} · ${pair.row.b} mostly ${MARKET_LONG[marketB.tier]}`;
}

/** The two funds' stated fees side by side, or `null` when either filing states none. */
export function feeWords(pair: OverlapPair<PairLine>): string | null {
  if (pair.feeA === null || pair.feeB === null) return null;
  const spread = Math.abs(pair.feeA.value - pair.feeB.value);
  return `Stated fees: ${pair.row.a} ${formatFeePct(pair.feeA.value)}, ${pair.row.b} ${formatFeePct(
    pair.feeB.value,
  )} (difference ${formatFeePct(spread)} a year)`;
}

function CompareLink({ pair }: { pair: OverlapPair<PairLine> }) {
  return (
    <Link className={`small ${styles.compare}`} href={pair.compareHref}>
      Compare <span aria-hidden="true">→</span>
      <span className="visually-hidden">
        {" "}
        {pair.row.a} with {pair.row.b}
      </span>
    </Link>
  );
}

/** The chip for a fund whose filing is only partly traced; nothing for a fully traced one. */
function coverageNote(ticker: string, coveragePct: number | null) {
  if (coveragePct === null || coverageBand(coveragePct) === "full") return null;
  return (
    <CellNote key={ticker}>
      {ticker} · {coverageChip(coveragePct)}
    </CellNote>
  );
}

/* ------------------------------------------------------------------------- */
/* Summary cards                                                             */
/* ------------------------------------------------------------------------- */

export function SummaryCards({ view }: { view: OverlapSectionsView }) {
  const highest = view.computed[0] ?? null;
  const distinct = view.sameMarketAscending[0] ?? null;
  const { breadth } = view;

  return (
    <div className={styles.cards}>
      <section className="card stack stack--tight">
        <h2 className="small muted">Highest overlap</h2>
        {highest && highest.band && highest.overlap !== null ? (
          <>
            <PairName pair={highest} slots={view.slots} />
            <p className={styles.cardFigure}>{formatShare(highest.overlap)}</p>
            <BandTag band={highest.band} gloss />
            <p className="small muted">
              Together {formatShare(highest.combined)} of your mix.
            </p>
            {highest.row.note ? <p className="small muted">{highest.row.note}</p> : null}
          </>
        ) : (
          <p className="small muted">No pair could be compared.</p>
        )}
      </section>

      <section className="card stack stack--tight">
        <h2 className="small muted">Overlap&rsquo;s effect on breadth</h2>
        {breadth.effective !== null && breadth.noOverlapEffective !== null ? (
          <>
            <p className={styles.cardFigure}>
              {effectiveWords(breadth.effective)}{" "}
              <span className="small muted">
                vs {effectiveWords(breadth.noOverlapEffective)}
              </span>
            </p>
            <p className="small">
              Your mix behaves like {effectiveWords(breadth.effective)} equally weighted
              companies. With no shared holdings it would behave like{" "}
              {effectiveWords(breadth.noOverlapEffective)}
              {breadth.overlapCostPct !== null
                ? ` (${breadth.overlapCostPct}% fewer)`
                : ""}
              .
            </p>
          </>
        ) : (
          <p className="small muted">Not computed for this portfolio.</p>
        )}
      </section>

      <section className="card stack stack--tight">
        <h2 className="small muted">Most distinct same-market pair</h2>
        {distinct && distinct.band && distinct.overlap !== null ? (
          <>
            <PairName pair={distinct} slots={view.slots} />
            <p className={styles.cardFigure}>{formatShare(distinct.overlap)}</p>
            <BandTag band={distinct.band} gloss />
            <p className="small muted">{marketWords(distinct)}.</p>
            {distinct.row.note ? (
              <p className="small muted">{distinct.row.note}</p>
            ) : null}
          </>
        ) : (
          <p className="small muted">No two funds share a dominant market.</p>
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* How to read overlap                                                       */
/* ------------------------------------------------------------------------- */

export function HowToRead() {
  return (
    <details className={styles.details}>
      <summary>How to read overlap</summary>
      <div className="stack stack--tight small">
        <p>
          Overlap is the share of value two funds hold in the same companies: for each
          company, the smaller of the two funds&rsquo; weights, added up. It is a share of
          each fund, not of your money.{" "}
          <Link href="/methodology/#overlap">How overlap works</Link>
        </p>
        <ul className={styles.legendList}>
          {OVERLAP_BANDS.map((band) => (
            <li key={band.key}>
              <BandTag band={band} /> — {band.range}. {band.gloss}.
            </li>
          ))}
        </ul>
        <p>
          A high overlap describes how two funds are built; it is not a reason to keep or
          change either one. Investors hold overlapping funds for reasons this page cannot
          see: a taxable gain that would be realised on a sale, funds held in different
          accounts (a workplace plan and an IRA, say), a temporary swap made while
          harvesting a tax loss, or a deliberate tilt toward one part of the market.
        </p>
        <p>
          Low holdings overlap does not mean low price correlation. Two funds that share
          few companies can still rise and fall together — for example, two different sets
          of US large-company stocks. This page measures holdings, not returns.
        </p>
      </div>
    </details>
  );
}

/* ------------------------------------------------------------------------- */
/* All pairs                                                                 */
/* ------------------------------------------------------------------------- */

type Filter = "all" | "high" | "same-market";

const CAPTIONS: Record<Filter, string> = {
  all: "Every pair of your funds, largest overlap first.",
  high: "Pairs of your funds that overlap by 50% or more, largest overlap first.",
  "same-market":
    "Pairs of your funds that share a dominant market, smallest overlap first.",
};

function PairTable({
  pairs,
  slots,
  caption,
}: {
  pairs: OverlapPair<PairLine>[];
  slots: ReadonlyMap<string, number>;
  caption: string;
}) {
  return (
    <TableScroll label="Overlap between your funds">
      <table className="table">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Pair</th>
            <th scope="col">Overlap</th>
            <th scope="col">Band</th>
            <th scope="col" className="num">
              Pair&rsquo;s share of your mix
            </th>
            <th scope="col">Context</th>
            <th scope="col">
              <span className="visually-hidden">Next step</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {pairs.map((pair) => {
            const fee = pair.band?.key === "very-high" ? feeWords(pair) : null;
            return (
              <tr key={`${pair.row.a}\u0000${pair.row.b}`}>
                <th scope="row">
                  <PairName pair={pair} slots={slots} />
                  {coverageNote(pair.row.a, pair.row.coverageAPct)}
                  {coverageNote(pair.row.b, pair.row.coverageBPct)}
                </th>
                <td>
                  {pair.overlap === null || pair.band === null ? (
                    <span className="muted">not computed</span>
                  ) : (
                    <OverlapMeter value={pair.overlap} band={pair.band} />
                  )}
                </td>
                <td>{pair.band === null ? "—" : <BandTag band={pair.band} />}</td>
                <td className="num">{formatShare(pair.combined)}</td>
                <td className="small">
                  <span className={styles.context}>
                    <span className="muted">{marketWords(pair)}</span>
                    {fee ? <span>{fee}</span> : null}
                    {pair.row.note ? (
                      <span className="muted">{pair.row.note}</span>
                    ) : null}
                  </span>
                </td>
                <td>
                  <CompareLink pair={pair} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableScroll>
  );
}

export function AllPairs({
  view,
  action,
}: {
  view: OverlapSectionsView;
  action: ReactNode;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const high = view.computed.filter((pair) => (pair.overlap ?? 0) >= HIGH_OVERLAP_MIN);

  const shown =
    filter === "high"
      ? high
      : filter === "same-market"
        ? view.sameMarketAscending
        : view.pairs;

  const filters: [Filter, string][] = [
    ["all", `All (${view.pairs.length})`],
    ["high", `Very high & high (${high.length})`],
    ["same-market", `Same-market, lowest first (${view.sameMarketAscending.length})`],
  ];

  return (
    <LensSection title="All pairs" action={action}>
      <div className={styles.pills} role="group" aria-label="Filter pairs">
        {filters.map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={styles.pill}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {shown.length > 0 ? (
        <PairTable pairs={shown} slots={view.slots} caption={CAPTIONS[filter]} />
      ) : (
        <p className="small muted">No pair matches this filter.</p>
      )}
    </LensSection>
  );
}

/* ------------------------------------------------------------------------- */
/* Most stacked companies                                                    */
/* ------------------------------------------------------------------------- */

export function StackedCompanies({ view }: { view: OverlapSectionsView }) {
  return (
    <LensSection title="Most stacked companies">
      <p className="small muted">
        Where the shared holdings sit: companies held by the most of your funds.
      </p>
      {view.stacked.length === 0 ? (
        <p className="small muted">No company is held by two or more of your funds.</p>
      ) : (
        <TableScroll label="Companies held by more than one of your funds">
          <table className="table">
            <caption className="visually-hidden">
              Companies held by the most of your funds, then by portfolio weight.
            </caption>
            <thead>
              <tr>
                <th scope="col">Company</th>
                <th scope="col" className="num">
                  Funds
                </th>
                <th scope="col">Held by</th>
                <th scope="col" className="num">
                  Your weight
                </th>
              </tr>
            </thead>
            <tbody>
              {view.stacked.map(({ row, funds }) => (
                <tr key={row.company_id}>
                  <th scope="row">
                    {row.name}
                    {row.ticker ? (
                      <span className="muted mono small"> {row.ticker}</span>
                    ) : null}
                  </th>
                  <td className="num">{formatCount(row.holder_count)}</td>
                  <td>
                    <span className={styles.fundList}>
                      {funds.map((ticker) => (
                        <FundName key={ticker} ticker={ticker} slots={view.slots} />
                      ))}
                    </span>
                  </td>
                  <td className="num">{formatShare(row.weight)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </LensSection>
  );
}
