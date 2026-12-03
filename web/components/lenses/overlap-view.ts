/**
 * The Overlap lens's reading aids: the four bands, the fund hue slots, each fund's
 * dominant market, the compare link and the companies held by the most funds.
 *
 * Everything here is arithmetic or grouping on numbers the workspace already holds
 * (`pairwiseOverlap`, the ledger rows, `feeFigure`). Nothing is fetched, and nothing
 * here decides what a reader should do: a band *describes* how much two funds share,
 * and the words for it (`gloss`) say what the funds are, never what to do about them.
 */

import { tierOf, type CountryTier } from "@/lib/classification.generated";
import { classOf, feeFigure, type FeeFigure } from "@/lib/fees";
import { encodeComparison } from "@/lib/fragment";
import type { FundDocument, LedgerRow, PortfolioEntry } from "@/lib/types";

import type { SortState } from "./lens-math";

/* ------------------------------------------------------------------------- */
/* Bands                                                                     */
/* ------------------------------------------------------------------------- */

export type BandKey = "very-high" | "high" | "moderate" | "low";

export interface OverlapBand {
  key: BandKey;
  label: string;
  /** What the funds are, structurally. Never an instruction. */
  gloss: string;
  /** The range in words, for the legend. */
  range: string;
  /** The band's lower edge: a pair at exactly this overlap belongs to this band. */
  min: number;
  /** The CSS token that tints the band's dot and bar; the label always says it too. */
  token: string;
}

/**
 * Four structural bands, ordered from the largest overlap down. Each is half-open on
 * its lower edge, so 75% is Very high, 50% is High and 20% is Moderate: one value, one
 * band, no boundary dispute (the same convention as the coverage bands).
 */
export const OVERLAP_BANDS: readonly OverlapBand[] = [
  {
    key: "very-high",
    label: "Very high",
    gloss: "Near-duplicates",
    range: "75% or more",
    min: 0.75,
    token: "var(--band-1)",
  },
  {
    key: "high",
    label: "High",
    gloss: "Heavy shared core",
    range: "50% to 75%",
    min: 0.5,
    token: "var(--band-2)",
  },
  {
    key: "moderate",
    label: "Moderate",
    gloss: "Partial overlap",
    range: "20% to 50%",
    min: 0.2,
    token: "var(--band-3)",
  },
  {
    key: "low",
    label: "Low",
    gloss: "Distinct holdings",
    range: "under 20%",
    min: 0,
    token: "var(--band-4)",
  },
];

/** The lower edge of the High band: "Very high & high" is a pair at or above it. */
export const HIGH_OVERLAP_MIN = 0.5;

/** The band an overlap fraction falls in. */
export function bandOf(overlap: number): OverlapBand {
  return (
    OVERLAP_BANDS.find((band) => overlap >= band.min) ??
    (OVERLAP_BANDS[OVERLAP_BANDS.length - 1] as OverlapBand)
  );
}

/* ------------------------------------------------------------------------- */
/* Fund hue slots                                                            */
/* ------------------------------------------------------------------------- */

/** `--fund-1` … `--fund-8` exist; a ninth fund reuses the first, and the ticker still names it. */
export const FUND_SLOTS = 8;

/** A fund's hue slot, by its first position in the portfolio. Funds only, in typed order. */
export function assignFundSlots(
  entries: readonly Pick<PortfolioEntry, "kind" | "key">[],
): Map<string, number> {
  const slots = new Map<string, number>();
  for (const entry of entries) {
    if (entry.kind !== "fund" || slots.has(entry.key)) continue;
    slots.set(entry.key, (slots.size % FUND_SLOTS) + 1);
  }
  return slots;
}

/* ------------------------------------------------------------------------- */
/* Dominant market                                                           */
/* ------------------------------------------------------------------------- */

export interface MarketMix {
  tier: CountryTier;
  /** The tier's share of the fund's traced weight whose country is known. */
  share: number;
}

/**
 * Each fund's largest market tier, from the fund's own traced weight in the ledger.
 * A fund with no placed country has no entry: "not placed" is a rendering, not a zero.
 */
export function dominantMarkets(
  rows: readonly LedgerRow[],
  countryOf: (companyId: string) => string | null,
): Map<string, MarketMix> {
  const byFund = new Map<string, Map<CountryTier, number>>();
  for (const row of rows) {
    const tier = tierOf(countryOf(row.company_id));
    if (tier === null) continue;
    for (const source of row.sources) {
      if (source.kind !== "fund" || source.weight <= 0) continue;
      const fund = byFund.get(source.ref) ?? new Map<CountryTier, number>();
      fund.set(tier, (fund.get(tier) ?? 0) + source.weight);
      byFund.set(source.ref, fund);
    }
  }

  const result = new Map<string, MarketMix>();
  for (const [ticker, tiers] of byFund) {
    let total = 0;
    let best: { tier: CountryTier; weight: number } | null = null;
    for (const [tier, weight] of tiers) {
      total += weight;
      if (best === null || weight > best.weight) best = { tier, weight };
    }
    if (best !== null && total > 0) {
      result.set(ticker, { tier: best.tier, share: best.weight / total });
    }
  }
  return result;
}

/* ------------------------------------------------------------------------- */
/* Pairs                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * The `/compare` link for two funds, each at 100%: the pair on its own, not your mix. A
 * fund keeps the class it was entered as, so `/compare` reads the fee this page reads.
 */
export function compareHref(a: string, b: string, clsA?: string, clsB?: string): string {
  const whole = (ticker: string, cls?: string) =>
    cls === undefined
      ? { ticker, weight_bp: 10_000 }
      : { ticker, weight_bp: 10_000, cls };
  return `/compare/#${encodeComparison([whole(a, clsA)], [whole(b, clsB)])}`;
}

export interface OverlapPair<Row> {
  row: Row;
  /** The overlap fraction, or `null` when the pair is withheld. */
  overlap: number | null;
  band: OverlapBand | null;
  /** The two funds' weights in your portfolio, added: the pair's share of your mix. */
  combined: number;
  marketA: MarketMix | null;
  marketB: MarketMix | null;
  sameMarket: boolean;
  feeA: FeeFigure | null;
  feeB: FeeFigure | null;
  compareHref: string;
}

/** What `decoratePairs` needs of a pair row. */
export interface PairRowLike {
  a: string;
  b: string;
  numbers: { overlap: number } | null;
}

/** Add the band, the market, the fees, the share of your mix and the compare link. */
export function decoratePairs<Row extends PairRowLike>(input: {
  rows: readonly Row[];
  fundWeights: Record<string, number>;
  markets: ReadonlyMap<string, MarketMix>;
  entries: readonly PortfolioEntry[];
  fundByTicker: ReadonlyMap<string, FundDocument>;
}): OverlapPair<Row>[] {
  const entryOf = (ticker: string): PortfolioEntry | undefined =>
    input.entries.find((item) => item.kind === "fund" && item.key === ticker);
  const feeOf = (ticker: string): FeeFigure | null => {
    const entry = entryOf(ticker);
    return entry ? feeFigure(input.fundByTicker.get(ticker), classOf(entry)) : null;
  };

  return input.rows.map((row) => {
    const marketA = input.markets.get(row.a) ?? null;
    const marketB = input.markets.get(row.b) ?? null;
    const overlap = row.numbers === null ? null : row.numbers.overlap;
    return {
      row,
      overlap,
      band: overlap === null ? null : bandOf(overlap),
      combined: (input.fundWeights[row.a] ?? 0) + (input.fundWeights[row.b] ?? 0),
      marketA,
      marketB,
      sameMarket: marketA !== null && marketB !== null && marketA.tier === marketB.tier,
      feeA: feeOf(row.a),
      feeB: feeOf(row.b),
      compareHref: compareHref(row.a, row.b, entryOf(row.a)?.cls, entryOf(row.b)?.cls),
    };
  });
}

/** Pairs that share a dominant market, the least-overlapping first. */
export function sameMarketAscending<Row extends PairRowLike>(
  pairs: readonly OverlapPair<Row>[],
): OverlapPair<Row>[] {
  return pairs
    .filter((pair) => pair.overlap !== null && pair.sameMarket)
    .sort((left, right) => (left.overlap ?? 0) - (right.overlap ?? 0));
}

/* ------------------------------------------------------------------------- */
/* Sorting the pair table                                                    */
/* ------------------------------------------------------------------------- */

/** The four sortable columns of the pair table. */
export type PairSortKey = "pair" | "overlap" | "band" | "combined";

/** A column's first click: names run A to Z, every number runs largest first. */
export const PAIR_SORT_FIRST: Record<PairSortKey, SortState<PairSortKey>["direction"]> = {
  pair: "ascending",
  overlap: "descending",
  band: "descending",
  combined: "descending",
};

/** A band's rank: Very high is 4 and Low is 1, so ascending reads Low to Very high. */
export function bandRank(band: OverlapBand): number {
  return OVERLAP_BANDS.length - OVERLAP_BANDS.indexOf(band);
}

/**
 * Order the pairs by one column. A withheld pair has no overlap and no band, so it
 * sits after every computed pair in both directions (reversing must not put the gaps
 * first), and ties fall back to the fund names so rows never swap between renders.
 */
export function sortOverlapPairs<Row extends { a: string; b: string }>(
  pairs: readonly OverlapPair<Row>[],
  sort: SortState<PairSortKey>,
): OverlapPair<Row>[] {
  const factor = sort.direction === "ascending" ? 1 : -1;
  const byNames = (left: OverlapPair<Row>, right: OverlapPair<Row>) =>
    left.row.a.localeCompare(right.row.a) || left.row.b.localeCompare(right.row.b);

  return [...pairs].sort((left, right) => {
    if (sort.key === "pair") return factor * byNames(left, right);
    if (left.overlap === null || right.overlap === null) {
      if (left.overlap !== right.overlap) return left.overlap === null ? 1 : -1;
      return byNames(left, right);
    }
    if (sort.key === "combined") {
      return factor * (left.combined - right.combined) || byNames(left, right);
    }
    if (sort.key === "band") {
      // A band is a group, not a number: inside one band the pairs read by name, and
      // the Overlap header orders them by size.
      const bands =
        left.band !== null && right.band !== null
          ? bandRank(left.band) - bandRank(right.band)
          : 0;
      return factor * bands || byNames(left, right);
    }
    return factor * (left.overlap - right.overlap) || byNames(left, right);
  });
}

/* ------------------------------------------------------------------------- */
/* Most stacked companies                                                    */
/* ------------------------------------------------------------------------- */

/** The three sortable columns of the stacked-companies table. */
export type StackedSortKey = "company" | "funds" | "weight";

/** A column's first click: names run A to Z, counts and weights run largest first. */
export const STACKED_SORT_FIRST: Record<
  StackedSortKey,
  SortState<StackedSortKey>["direction"]
> = { company: "ascending", funds: "descending", weight: "descending" };

/** How many stacked companies the lens lists. */
export const STACKED_LIMIT = 8;

export interface StackedCompany {
  row: LedgerRow;
  /** The funds that hold it, in the ledger's source order. */
  funds: string[];
}

/**
 * The companies held by the most of your funds at once, then by your weight, then by
 * company id so the order never depends on the input order. A company held by one fund
 * is not stacked, and a fund source with no weight is not a holder.
 */
export function stackedCompanies(
  rows: readonly LedgerRow[],
  limit: number = STACKED_LIMIT,
): StackedCompany[] {
  return rows
    .filter((row) => row.holder_count >= 2)
    .sort(
      (left, right) =>
        right.holder_count - left.holder_count ||
        right.weight - left.weight ||
        left.company_id.localeCompare(right.company_id),
    )
    .slice(0, limit)
    .map((row) => ({
      row,
      funds: row.sources
        .filter((source) => source.kind === "fund" && source.weight > 0)
        .map((source) => source.ref),
    }));
}

/**
 * Order the listed companies by one column. Ties keep the lens's own order (funds
 * held, then your weight, then company id), in that fixed direction, so the default
 * sort reproduces `stackedCompanies` exactly and two equal rows never swap.
 */
export function sortStacked(
  items: readonly StackedCompany[],
  sort: SortState<StackedSortKey>,
): StackedCompany[] {
  const factor = sort.direction === "ascending" ? 1 : -1;
  const own = (left: StackedCompany, right: StackedCompany) =>
    right.row.holder_count - left.row.holder_count ||
    right.row.weight - left.row.weight ||
    left.row.company_id.localeCompare(right.row.company_id);

  return [...items].sort((left, right) => {
    const primary =
      sort.key === "company"
        ? left.row.name.localeCompare(right.row.name)
        : sort.key === "funds"
          ? left.row.holder_count - right.row.holder_count
          : left.row.weight - right.row.weight;
    return factor * primary || own(left, right);
  });
}
