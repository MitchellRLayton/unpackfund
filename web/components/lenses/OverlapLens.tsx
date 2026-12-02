"use client";

/**
 * Overlap: how much of two funds is the same money.
 *
 * The definition is `/compare`'s, stated once and used once: for each company, the
 * smaller of the two funds' weights, added up (`lookthrough-math-and-qa` §4). It is
 * symmetric, it is a share of a fund and never of the visitor's money, and the
 * numbers are printed in a real table — an overlap is a proportion of two
 * portfolios, and a picture of a matrix would be a heat map with no readable value
 * in it.
 *
 * The rule that keeps the table honest is the coverage band, and it is one rule
 * across the site: 70% and above prints plainly, 60% up to but not including 70%
 * prints with a qualifier that says the number is a floor, below 60% withholds. An
 * overlap can only be too low when a fund cannot place its own weight — the
 * untraced part can hide a company both funds hold, never invent one — so the band
 * decides how loudly the row has to say so. A withheld pair still gets a row: its
 * numbers say "not computed" and the Note column names the fund.
 *
 * The definition itself is stated once, in the closed "How to read overlap" note,
 * which links to `/methodology/#overlap`, so this lens states no concept twice (R4).
 *
 * Layout (operator's choice, 2026-12-01, from the overlap-interpretation prototype):
 * the headline, three summary cards, the closed reading note, the filterable pair
 * table and, last, the companies held by the most of your funds. Bands describe how
 * much two funds share; nothing on this lens says what to do about it.
 */

import { useMemo } from "react";

import type { LensProps } from "@/components/workspace/types";
import { buildEffectiveHoldingsView } from "@/lib/effective-holdings-view";
import { saveCsv } from "@/lib/export";
import { formatShare } from "@/lib/format";

import { LensAnswer, LensExport, LensProblem, LensState } from "./lens-chrome";
import { lensCsvName, overlapCsv, type OverlapCsvRow } from "./lens-csv";
import { lensGateState } from "./lens-gate";
import {
  pairwiseOverlap,
  pairVerdict,
  type FundPairOverlap,
  type PairState,
  type SortState,
} from "./lens-math";
import {
  AllPairs,
  HowToRead,
  StackedCompanies,
  SummaryCards,
  type OverlapSectionsView,
} from "./OverlapSections";
import {
  assignFundSlots,
  decoratePairs,
  dominantMarkets,
  sameMarketAscending,
  stackedCompanies,
} from "./overlap-view";

interface PairRow {
  a: string;
  b: string;
  coverageAPct: number | null;
  coverageBPct: number | null;
  /** The numbers, or `null` when the pair is withheld. */
  numbers: FundPairOverlap | null;
  /** `printed`, `floor` (a qualifier in the Note column) or `withheld` (no numbers). */
  state: PairState;
  /** The qualifier or the reason, in the words the band system uses. */
  note: string | null;
}

type OverlapSortKey =
  "overlap" | "onlyA" | "onlyB" | "sharedCompanies" | "unionCompanies";

const DEFAULT_SORT: SortState<OverlapSortKey> = {
  key: "overlap",
  direction: "descending",
};

/**
 * Order the pairs by one numeric column. A withheld pair has no numbers, so it sits
 * after every computed pair in both directions — reversing the sort must not put the
 * gaps first — and ties fall back to the fund names so rows never swap between renders.
 */
export function sortPairs<
  T extends { a: string; b: string; numbers: FundPairOverlap | null },
>(rows: readonly T[], sort: SortState<OverlapSortKey>): T[] {
  const factor = sort.direction === "ascending" ? 1 : -1;
  return [...rows].sort((left, right) => {
    if (left.numbers === null || right.numbers === null) {
      if (left.numbers !== right.numbers) return left.numbers === null ? 1 : -1;
    } else {
      const difference = left.numbers[sort.key] - right.numbers[sort.key];
      if (difference !== 0) return factor * difference;
    }
    return left.a.localeCompare(right.a) || left.b.localeCompare(right.b);
  });
}

export function OverlapLens({ model }: LensProps) {
  const gate = lensGateState(model);
  const ledger = model.ledger;
  const docs = model.fundByTicker;
  const fundWeights = model.split.fundWeights;
  const entries = model.portfolio.entries;
  const countryOf = model.countryOf;

  const analysis = useMemo(() => {
    if (!ledger) return null;
    const tickers = Object.keys(fundWeights);
    const pairs = pairwiseOverlap({
      rows: ledger.rows,
      weights: fundWeights,
      tickers,
    });

    const byKey = new Map<string, FundPairOverlap>();
    for (const pair of pairs) byKey.set(`${pair.a}\u0000${pair.b}`, pair);

    /**
     * A fund that is not in the mix at all is not a coverage question, so it is
     * answered before the bands are asked: no filing, or no amount entered.
     */
    const structuralReason = (ticker: string): string | null => {
      if (!docs.has(ticker)) return `${ticker} has no filing`;
      if ((fundWeights[ticker] ?? 0) <= 0) {
        return `${ticker} has no amount in your portfolio`;
      }
      return null;
    };

    const rows: PairRow[] = [];
    for (let index = 0; index < tickers.length; index += 1) {
      const a = tickers[index];
      if (a === undefined) continue;
      for (let other = index + 1; other < tickers.length; other += 1) {
        const b = tickers[other];
        if (b === undefined) continue;

        const coverageAPct = docs.get(a)?.coverage_pct ?? null;
        const coverageBPct = docs.get(b)?.coverage_pct ?? null;
        const structural = [structuralReason(a), structuralReason(b)].filter(
          (reason): reason is string => reason !== null,
        );

        const verdict =
          structural.length > 0
            ? { state: "withheld" as PairState, note: `${structural.join(" and ")}.` }
            : pairVerdict(
                { ticker: a, coveragePct: coverageAPct },
                { ticker: b, coveragePct: coverageBPct },
              );

        rows.push({
          a,
          b,
          coverageAPct,
          coverageBPct,
          numbers:
            verdict.state === "withheld" ? null : (byKey.get(`${a}\u0000${b}`) ?? null),
          state: verdict.state,
          note: verdict.note,
        });
      }
    }

    // The headline names the largest overlap whatever the reader filters to, and the
    // table lists the pairs in the same order.
    rows.splice(0, rows.length, ...sortPairs(rows, DEFAULT_SORT));

    const best = rows.find((row) => row.numbers !== null) ?? null;

    const decorated = decoratePairs({
      rows,
      fundWeights,
      markets: dominantMarkets(ledger.rows, countryOf),
      entries,
      fundByTicker: docs,
    });
    const view: OverlapSectionsView = {
      slots: assignFundSlots(entries),
      pairs: decorated,
      computed: decorated.filter((pair) => pair.overlap !== null),
      sameMarketAscending: sameMarketAscending(decorated),
      stacked: stackedCompanies(ledger.rows),
      breadth: buildEffectiveHoldingsView({
        effective: ledger.effective,
        rows: ledger.rows,
        benchmark: null,
        fundCount: tickers.length,
        directCount: entries.filter((entry) => entry.kind !== "fund").length,
      }),
    };

    return { tickers, rows, best, view };
  }, [ledger, docs, fundWeights, entries, countryOf]);

  if (gate.kind === "blocked") {
    return <LensState title={gate.title} body={gate.body} />;
  }

  if (!analysis) {
    return (
      <LensState
        title="Working out the look-through"
        body="The ledger is aggregating the funds' filings. This lens reads only the finished ledger, so it waits for it."
      />
    );
  }

  const { tickers, rows, best, view } = analysis;
  const releaseAsOf = model.releaseAsOf ?? "unknown";

  if (tickers.length < 2) {
    return (
      <LensState
        title="Overlap needs two funds"
        body="Your portfolio holds one fund, and an overlap is a comparison between two. Add a second fund and every pair will be listed here; the Companies and Markets lenses already cover what you own today."
      />
    );
  }

  const exportOverlap = () => {
    const csvRows: OverlapCsvRow[] = rows.map((row) => ({
      a: row.a,
      b: row.b,
      overlap: row.numbers === null ? null : row.numbers.overlap,
      onlyA: row.numbers === null ? null : row.numbers.onlyA,
      onlyB: row.numbers === null ? null : row.numbers.onlyB,
      sharedCompanies: row.numbers === null ? null : row.numbers.sharedCompanies,
      unionCompanies: row.numbers === null ? null : row.numbers.unionCompanies,
      coverageAPct: row.coverageAPct,
      coverageBPct: row.coverageBPct,
      state: row.state,
      note: row.note,
    }));
    saveCsv(
      overlapCsv(csvRows, releaseAsOf),
      lensCsvName("overlap", new Date(), releaseAsOf),
    );
  };

  // The answer names the qualifier too: a floor printed in the strip without its
  // reason would be the one place on the page where the number stood alone.
  const answer =
    best === null || best.numbers === null
      ? "No pair of your funds can be compared: at least one fund in every pair is below the 60% coverage floor."
      : `${best.a} and ${best.b} hold ${formatShare(
          best.numbers.overlap,
        )} of their value in the same companies.${best.note === null ? "" : ` ${best.note}`}`;

  return (
    <div className="stack">
      <LensProblem model={model} />
      <LensAnswer>{answer}</LensAnswer>
      <SummaryCards view={view} />
      <HowToRead />
      {/* The CSV still carries every pair and every column the old table printed, so
          the export is where the shared-company counts and the one-sided shares live. */}
      <AllPairs
        view={view}
        action={<LensExport label="pairwise overlap" onExport={exportOverlap} />}
      />
      <StackedCompanies view={view} />
    </div>
  );
}
