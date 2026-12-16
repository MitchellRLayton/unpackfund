/**
 * The structural comparison `/compare` shows, and its live blend, as pure arithmetic.
 *
 * Every figure is read from the functions the rest of the site already uses —
 * `buildOverlap` (both ledgers), `effectiveHoldings`, `computeSizeSplit`, the Markets
 * lens's `marketSplit`, `portfolioFee` — so this page cannot disagree with the lens that
 * shows the same portfolio. Weights stay shares of each whole mix; what could not be
 * placed is a number of its own and is never spread over what could.
 *
 * **Withholding.** When a column's matched share is under the 60% line
 * (`effectiveHoldings` band `"none"`), every figure derived from the matched companies —
 * the effective counts and HHI, the top-N shares, the largest holding, the half-of-money
 * rank, the curve and the risk band — is `null` or empty (math §5). Market, size and
 * footprint weights are shares of the whole mix and travel with their own unplaced
 * figure, so they stay.
 */

import { cumulativeCurve, k50, sortWeights } from "@/lib/concentration";
import {
  DEFAULT_PROVIDER,
  tierOf,
  type CountryTier,
  type Provider,
} from "@/lib/country-tier";
import { effectiveHoldings, type EffectiveHoldings } from "@/lib/effective-holdings";
import { bandFor, type DiversificationBand } from "@/lib/effective-holdings-view";
import { documentsCarryFees, positionsFee, type PortfolioFee } from "@/lib/fees";
import {
  formatCount,
  formatFeeAverage,
  formatKnownShare,
  formatPct1,
  formatSignedDelta,
} from "@/lib/format";
import { encodePortfolio, fundEntries } from "@/lib/fragment";
import { buildOverlap, type Overlap, type OverlapRow } from "@/lib/overlap";
import {
  computeSizeSplit,
  SIZE_BAND_LABELS,
  SIZE_BANDS,
  type SizeSplit,
} from "@/lib/size-split";
import type {
  CompanyCountryMaps,
  CompanySizes,
  FundDocument,
  FundWeight,
  Ledger,
  LedgerRow,
  SizeBand,
} from "@/lib/types";

import {
  MARKET_BUCKETS,
  MARKET_LONG,
  marketSplit,
  type MarketBucket,
  type MarketSplit,
} from "@/components/lenses/lens-math";
import { bandOf, type OverlapBand } from "@/components/lenses/overlap-view";

import { onlyRows } from "./result";
import { scaleToWhole } from "./sides";

export type Side = "A" | "B";

export interface TopCompany {
  name: string;
  ticker: string | null;
  /** Fraction of the whole mix. */
  weight: number;
}

/** The three market tiers of one column, as shares of the whole mix. */
export interface MarketWeights {
  byTier: Record<MarketBucket, number>;
  placed: number;
  unplaced: number;
}

/** Everything one column of the scorecard prints: Mix A, Mix B, or a blend of them. */
export interface ColumnFacts {
  effective: EffectiveHoldings;
  band: DiversificationBand | null;
  /** `Σ sᵢ²` over traced company shares; read this, never `effective.hhi`. */
  hhi: number | null;
  /** Share of the whole mix in the N largest companies. */
  top10: number | null;
  top25: number | null;
  top50: number | null;
  top1: TopCompany | null;
  /** Companies it takes to hold half of the money traced to companies. */
  k50: number | null;
  /** Cumulative shares of the traced company weight, largest first; ends at 1. */
  curve: number[];
  markets: MarketWeights | null;
  nonUs: number | null;
  /** Countries carrying at least 0.01% of the mix. */
  countryCount: number | null;
  size: SizeSplit | null;
  giantLarge: number | null;
  midMicro: number | null;
  fee: PortfolioFee | null;
  equityShare: number;
  /** Fraction of the whole mix traced to a company. */
  coverage: number;
  /** Oldest filing period among the funds that carry weight. */
  oldest: string | null;
}

export interface MixFacts extends ColumnFacts {
  label: string;
  /** The Markets lens's own reading of this mix, or `null` without a country map. */
  split: MarketSplit | null;
  /** Some fund in this mix publishes a flattened fund-of-funds vector. */
  flattened: boolean;
}

export interface MarketCompareRow {
  bucket: MarketBucket;
  label: string;
  weightA: number;
  weightB: number;
  /** `weightA − weightB`. */
  delta: number;
}

export interface CountryShiftRow {
  code: string;
  tier: CountryTier;
  weightA: number;
  weightB: number;
  delta: number;
}

export interface SizeCompareRow {
  band: SizeBand;
  label: string;
  weightA: number;
  weightB: number;
  delta: number;
}

export interface FootprintCell {
  a: number;
  b: number;
  delta: number;
}

export interface FootprintMatrixData {
  cells: Record<MarketBucket, Record<SizeBand, FootprintCell>>;
  rowTotals: Record<MarketBucket, FootprintCell>;
  colTotals: Record<SizeBand, FootprintCell>;
  placedA: number;
  placedB: number;
  unplacedA: number;
  unplacedB: number;
  maxCellWeight: number;
  maxAbsDelta: number;
}

/**
 * Each mix's traced weight beyond what both hold, in two parts. For a mix:
 * `overlap + tilt + alone` is its long traced weight (`overlap + onlyA`), while `short`
 * holds any net short company weight excluded from long-only overlap
 * (`overlap + tilt + alone + short === coverage`).
 */
export interface OverlapParts {
  /** Extra weight in companies both mixes hold long (`w_A > 0 && w_B > 0`): `Σ max(0, w_own − w_other)`. */
  tiltA: number;
  tiltB: number;
  /** Companies both mixes hold long where that side's weight is the larger. */
  tiltACount: number;
  tiltBCount: number;
  /** Long weight in companies the other mix does not hold long (`w_other <= 0`). */
  aloneA: number;
  aloneB: number;
  /** Net short company weight (`Σ_{w < 0} w`, `<= 0`), excluded from long-only overlap. */
  shortA: number;
  shortB: number;
}

/**
 * Where the shared weight (`Σ min`) sits. Shares of each whole mix, like the overlap
 * itself; what could not be placed is its own figure.
 */
export interface SharedPlacement {
  markets: { byTier: Record<MarketBucket, number>; unplaced: number } | null;
  sizes: {
    rows: ReadonlyArray<{ band: SizeBand; weight: number }>;
    giantLarge: number;
    midMicro: number;
    unplaced: number;
  } | null;
}

/** One fund of Mix A against one fund of Mix B, each taken whole. */
export interface FundPair {
  a: string;
  b: string;
  /** The fund's weight inside its own mix. */
  weightA: number;
  weightB: number;
  overlap: number;
  band: OverlapBand;
  sharedCompanies: number;
}

export interface ShiftHighlight {
  id: "market" | "size" | "breadth" | "fee";
  label: string;
  value: string;
  detail: string;
}

export interface CompareProfile {
  a: MixFacts;
  b: MixFacts;
  marketRows: MarketCompareRow[];
  /** The largest country differences, biggest first, at most eight. */
  countryShifts: CountryShiftRow[];
  sizeRows: SizeCompareRow[];
  bandLabels: Record<SizeBand, string>;
  footprint: FootprintMatrixData | null;
  footprintSummary: string | null;
  breadth: { factor: number; broader: Side | "same" } | null;
  overlapPct: number;
  /** `½ Σ |w_A − w_B|` over traced companies, long positions only. */
  activeShare: number;
  overlapBand: OverlapBand;
  onlyA: number;
  onlyB: number;
  parts: OverlapParts;
  /** `null` when nothing is shared, or neither domiciles nor sizes are loaded. */
  sharedPlacement: SharedPlacement | null;
  /** Every fund of A against every fund of B, most alike first; empty for one against one. */
  fundPairs: FundPair[];
  sharedCount: number;
  onlyACount: number;
  onlyBCount: number;
  unionCount: number;
  /** `fee_A − fee_B`, only when both averages are shown. */
  feeDelta: number | null;
  hasNonEquity: boolean;
  oldestOverall: string | null;
  highlights: ShiftHighlight[];
}

export interface BlendFootprint {
  cells: Record<MarketBucket, Record<SizeBand, number>>;
  rowTotals: Record<MarketBucket, number>;
  colTotals: Record<SizeBand, number>;
  placed: number;
  maxCell: number;
}

export interface BlendResult extends ColumnFacts {
  alphaPct: number;
  betaPct: number;
  /** `Σ min(blend, A)` and `Σ min(blend, B)`. */
  overlapWithA: number;
  overlapWithB: number;
  footprint: BlendFootprint | null;
  /** The blend as a portfolio link: whole basis points, summing to 10,000. */
  xrayHref: string;
  /** What the link had to give up: a portfolio holds one class per fund. Else `null`. */
  xrayClassNote: string | null;
}

/** `VOO` · `VTI + VXUS` · `Mix A (3 funds)`. */
export function mixShortLabel(entries: readonly FundWeight[], side: Side): string {
  if (entries.length === 0) return `Mix ${side}`;
  if (entries.length === 1) return entries[0]?.ticker ?? `Mix ${side}`;
  if (entries.length === 2) return entries.map((entry) => entry.ticker).join(" + ");
  return `Mix ${side} (${formatCount(entries.length)} funds)`;
}

/** Two mixes that would be named alike are named by their side instead. */
export function mixLabels(
  a: readonly FundWeight[],
  b: readonly FundWeight[],
): [string, string] {
  const labelA = mixShortLabel(a, "A");
  const labelB = mixShortLabel(b, "B");
  return labelA === labelB ? ["Mix A", "Mix B"] : [labelA, labelB];
}

/** Basis points per fund → fractions of the mix. */
function fractions(entries: readonly FundWeight[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const entry of entries) {
    out[entry.ticker] = (out[entry.ticker] ?? 0) + entry.weight_bp / 10_000;
  }
  return out;
}

interface Weighted {
  name: string;
  ticker: string | null;
  weight: number;
}

type Concentration = Pick<
  ColumnFacts,
  "band" | "hhi" | "top10" | "top25" | "top50" | "top1" | "k50" | "curve"
>;

/** The figures derived from the matched companies, withheld together under 60%. */
function concentrationOf(
  rows: readonly Weighted[],
  effective: EffectiveHoldings,
): Concentration {
  if (effective.band === "none") {
    return {
      band: null,
      hhi: null,
      top10: null,
      top25: null,
      top50: null,
      top1: null,
      k50: null,
      curve: [],
    };
  }
  const ranked = sortWeights(rows);
  const topShareOfMix = (n: number) =>
    ranked.slice(0, n).reduce((sum, row) => sum + row.weight, 0);
  const curve = cumulativeCurve(ranked);
  const first = ranked[0];
  return {
    band: effective.core === null ? null : bandFor(effective.core),
    // `effectiveHoldings` keeps the raw sum below the line; a column does not.
    hhi: effective.hhi,
    top10: topShareOfMix(10),
    top25: topShareOfMix(25),
    top50: topShareOfMix(50),
    top1: first ? { name: first.name, ticker: first.ticker, weight: first.weight } : null,
    k50: curve.length > 0 ? k50(curve) : null,
    curve,
  };
}

function marketWeights(byTier: Record<MarketBucket, number>): MarketWeights {
  const placed = MARKET_BUCKETS.reduce((sum, tier) => sum + byTier[tier], 0);
  return { byTier, placed, unplaced: Math.max(0, 1 - placed) };
}

function tierWeights(split: MarketSplit): MarketWeights {
  const byTier: Record<MarketBucket, number> = { US: 0, DM: 0, EM: 0 };
  for (const tier of split.tiers) byTier[tier.bucket] = tier.weight;
  return marketWeights(byTier);
}

/** Countries that carry enough of a mix to count: 0.01%. */
const COUNTRY_FLOOR = 0.0001;
/** A country difference smaller than 0.05 points is not listed. */
const SHIFT_FLOOR = 0.0005;
const SHIFT_LIMIT = 8;
/** A market or size difference earns a highlight tile from one point. */
const HIGHLIGHT_FLOOR = 0.01;
/** The same threshold the Effective holdings verdict uses for "about as diversified". */
const SAME_BREADTH = 1.15;

function countCountries(weights: Iterable<number>): number {
  let count = 0;
  for (const weight of weights) if (weight >= COUNTRY_FLOOR) count += 1;
  return count;
}

function sizeFigures(
  size: SizeSplit | null,
): Pick<ColumnFacts, "size" | "giantLarge" | "midMicro"> {
  if (!size) return { size: null, giantLarge: null, midMicro: null };
  const weightOf = (band: SizeBand) =>
    size.rows.find((row) => row.band === band)?.weight ?? 0;
  return {
    size,
    giantLarge: weightOf("giant") + weightOf("large"),
    midMicro: weightOf("mid") + weightOf("small") + weightOf("micro"),
  };
}

function oldestOf(dates: ReadonlyArray<string | null>): string | null {
  let oldest: string | null = null;
  for (const date of dates) {
    if (date !== null && (oldest === null || date < oldest)) oldest = date;
  }
  return oldest;
}

/** Share of the mix filed as equity, from the fund's own composition where it has one. */
function equityShareOf(
  funds: readonly FundDocument[],
  weights: Record<string, number>,
): number {
  let total = 0;
  for (const fund of funds) {
    const weight = weights[fund.ticker] ?? 0;
    if (weight <= 0) continue;
    const bp = fund.categories
      ? fund.categories.equity
      : fund.holdings.reduce(
          (sum, row) => (row.asset_cat === "equity" ? sum + row.weight_bp : sum),
          0,
        );
    total += weight * (bp / 10_000);
  }
  return total;
}

function documentsOf(
  ...groups: ReadonlyArray<readonly FundDocument[]>
): Map<string, FundDocument> {
  const documents = new Map<string, FundDocument>();
  for (const group of groups) {
    for (const fund of group) documents.set(fund.ticker, fund);
  }
  return documents;
}

/** The class a comparison's fund is read as: the one typed, else the published ticker. */
function classTickerOf(entry: FundWeight): string {
  return entry.cls ?? entry.ticker;
}

/** The mix's fee, every fund read at the class it was entered as. */
function feeOf(
  entries: readonly FundWeight[],
  documents: ReadonlyMap<string, FundDocument>,
): PortfolioFee | null {
  if (!documentsCarryFees(documents.values())) return null;
  return positionsFee(
    entries.map((entry) => ({
      fund: entry.ticker,
      classTicker: classTickerOf(entry),
      weight: entry.weight_bp / 10_000,
    })),
    documents,
  );
}

interface SideInput {
  label: string;
  ledger: Ledger;
  entries: readonly FundWeight[];
  funds: readonly FundDocument[];
  documents: ReadonlyMap<string, FundDocument>;
  countries: CompanyCountryMaps | null;
  sizes: CompanySizes | null;
  provider: Provider;
  asOf?: string;
}

function mixFacts(input: SideInput): MixFacts {
  const { ledger, funds, countries, sizes } = input;
  const weights = fractions(input.entries);
  const held = funds.filter((fund) => (weights[fund.ticker] ?? 0) > 0);
  const split = countries
    ? marketSplit({
        rows: ledger.rows,
        countryOf: (companyId) => countries.companies[companyId] ?? null,
        contested: countries.contested,
        unmapped: ledger.unmapped,
        metrics: ledger.metrics,
        funds: [...funds],
        weights,
        provider: input.provider,
        asOf: input.asOf,
      })
    : null;
  const markets = split ? tierWeights(split) : null;

  return {
    label: input.label,
    split,
    flattened: held.some((fund) => Boolean(fund.lookthrough)),
    effective: ledger.effective,
    ...concentrationOf(ledger.rows, ledger.effective),
    markets,
    nonUs: markets ? markets.byTier.DM + markets.byTier.EM : null,
    countryCount: split
      ? countCountries(split.countries.map((country) => country.weight))
      : null,
    ...sizeFigures(sizes ? computeSizeSplit(ledger, sizes) : null),
    fee: feeOf(input.entries, input.documents),
    equityShare: equityShareOf(funds, weights),
    coverage: ledger.metrics.resolved_weight,
    oldest: oldestOf(held.map((fund) => fund.as_of)),
  };
}

/** The market tier a company is placed in, by the precedence the Markets lens uses. */
function placedTier(
  row: Pick<LedgerRow, "company_id" | "country">,
  countries: CompanyCountryMaps,
  provider: Provider,
  asOf?: string,
): CountryTier | null {
  const code =
    countries.companies[row.company_id] ??
    countries.contested?.[row.company_id] ??
    row.country;
  return tierOf(code, { provider, asOf });
}

/** Weight below this is float noise, not a part of anything. */
const SHARED_FLOOR = 0.00005;

/**
 * Mix weights are sums of basis points times basis points, so two that differ differ by at
 * least 1e-8. Anything smaller is what floating point leaves between equal weights.
 */
const SAME_WEIGHT = 1e-12;

function overlapParts(rows: readonly OverlapRow[]): OverlapParts {
  const parts: OverlapParts = {
    tiltA: 0,
    tiltB: 0,
    tiltACount: 0,
    tiltBCount: 0,
    aloneA: 0,
    aloneB: 0,
    shortA: 0,
    shortB: 0,
  };
  for (const row of rows) {
    if (row.weightA < 0) parts.shortA += row.weightA;
    if (row.weightB < 0) parts.shortB += row.weightB;
    // Long positions only, matching `buildOverlap`'s `inBoth = posA > 0 && posB > 0`.
    const a = Math.max(0, row.weightA);
    const b = Math.max(0, row.weightB);
    if (a > 0 && b > 0) {
      if (a - b > SAME_WEIGHT) {
        parts.tiltA += a - b;
        parts.tiltACount += 1;
      } else if (b - a > SAME_WEIGHT) {
        parts.tiltB += b - a;
        parts.tiltBCount += 1;
      }
    } else {
      // A net short on one side leaves the other side's long holding in "alone" and `onlyRows`.
      parts.aloneA += a;
      parts.aloneB += b;
    }
  }
  return parts;
}

function sharedPlacement(
  overlap: Overlap,
  countries: CompanyCountryMaps | null,
  sizes: CompanySizes | null,
  provider: Provider,
  asOf?: string,
): SharedPlacement | null {
  if (overlap.overlap <= SHARED_FLOOR || (!countries && !sizes)) return null;
  const filed = new Map<string, LedgerRow>();
  for (const row of [...overlap.ledgerB.rows, ...overlap.ledgerA.rows]) {
    filed.set(row.company_id, row);
  }
  const shared: LedgerRow[] = [];
  for (const row of overlap.rows) {
    const weight = Math.min(Math.max(0, row.weightA), Math.max(0, row.weightB));
    const source = filed.get(row.company_id);
    if (weight > 0 && source) shared.push({ ...source, weight });
  }

  let markets: SharedPlacement["markets"] = null;
  if (countries) {
    const byTier: Record<MarketBucket, number> = { US: 0, DM: 0, EM: 0 };
    for (const row of shared) {
      const tier = placedTier(row, countries, provider, asOf);
      if (tier) byTier[tier] += row.weight;
    }
    const placed = byTier.US + byTier.DM + byTier.EM;
    markets = { byTier, unplaced: Math.max(0, overlap.overlap - placed) };
  }

  let split: SharedPlacement["sizes"] = null;
  if (sizes) {
    const size = computeSizeSplit({ rows: shared }, sizes);
    const weightOf = (band: SizeBand) =>
      size.rows.find((row) => row.band === band)?.weight ?? 0;
    split = {
      rows: size.rows.map((row) => ({ band: row.band, weight: row.weight })),
      giantLarge: weightOf("giant") + weightOf("large"),
      midMicro: weightOf("mid") + weightOf("small") + weightOf("micro"),
      unplaced: Math.max(0, overlap.overlap - size.placed),
    };
  }

  return { markets, sizes: split };
}

function fundPairs(
  entriesA: readonly FundWeight[],
  entriesB: readonly FundWeight[],
  fundsA: readonly FundDocument[],
  fundsB: readonly FundDocument[],
): FundPair[] {
  const held = (entries: readonly FundWeight[], funds: readonly FundDocument[]) =>
    Object.entries(fractions(entries)).flatMap(([ticker, weight]) => {
      const fund = funds.find((item) => item.ticker === ticker);
      return fund && weight > 0 ? [{ ticker, weight, fund }] : [];
    });
  const left = held(entriesA, fundsA);
  const right = held(entriesB, fundsB);
  // One fund against one fund is the overlap itself, which the panel already states.
  if (left.length * right.length < 2) return [];

  const pairs: FundPair[] = [];
  for (const a of left) {
    for (const b of right) {
      const pair = buildOverlap({
        a: { funds: [a.fund], weightsBp: { [a.ticker]: 10_000 } },
        b: { funds: [b.fund], weightsBp: { [b.ticker]: 10_000 } },
      });
      pairs.push({
        a: a.ticker,
        b: b.ticker,
        weightA: a.weight,
        weightB: b.weight,
        overlap: pair.overlap,
        band: bandOf(pair.overlap),
        sharedCompanies: pair.sharedCount,
      });
    }
  }
  return pairs.sort(
    (x, y) => y.overlap - x.overlap || x.a.localeCompare(y.a) || x.b.localeCompare(y.b),
  );
}

function emptyBandRecord<T>(make: () => T): Record<SizeBand, T> {
  return {
    giant: make(),
    large: make(),
    mid: make(),
    small: make(),
    micro: make(),
  };
}

function buildFootprint(
  rowsA: readonly LedgerRow[],
  rowsB: readonly LedgerRow[],
  countries: CompanyCountryMaps,
  sizes: CompanySizes,
  provider: Provider,
  asOf?: string,
): FootprintMatrixData | null {
  const zero = (): FootprintCell => ({ a: 0, b: 0, delta: 0 });
  const cells: Record<MarketBucket, Record<SizeBand, FootprintCell>> = {
    US: emptyBandRecord(zero),
    DM: emptyBandRecord(zero),
    EM: emptyBandRecord(zero),
  };
  const place = (rows: readonly LedgerRow[], side: "a" | "b") => {
    for (const row of rows) {
      if (row.weight <= 0) continue;
      const tier = placedTier(row, countries, provider, asOf);
      const size = sizes.caps[row.company_id];
      if (!tier || !size) continue;
      cells[tier][size.band][side] += row.weight;
    }
  };
  place(rowsA, "a");
  place(rowsB, "b");

  const rowTotals: Record<MarketBucket, FootprintCell> = {
    US: zero(),
    DM: zero(),
    EM: zero(),
  };
  const colTotals = emptyBandRecord(zero);
  let placedA = 0;
  let placedB = 0;
  let maxCellWeight = 0;
  let maxAbsDelta = 0;

  for (const tier of MARKET_BUCKETS) {
    for (const band of SIZE_BANDS) {
      const cell = cells[tier][band];
      cell.delta = cell.a - cell.b;
      rowTotals[tier].a += cell.a;
      rowTotals[tier].b += cell.b;
      colTotals[band].a += cell.a;
      colTotals[band].b += cell.b;
      placedA += cell.a;
      placedB += cell.b;
      maxCellWeight = Math.max(maxCellWeight, cell.a, cell.b);
      maxAbsDelta = Math.max(maxAbsDelta, Math.abs(cell.delta));
    }
    rowTotals[tier].delta = rowTotals[tier].a - rowTotals[tier].b;
  }
  for (const band of SIZE_BANDS) {
    colTotals[band].delta = colTotals[band].a - colTotals[band].b;
  }

  if (placedA <= 0 && placedB <= 0) return null;

  return {
    cells,
    rowTotals,
    colTotals,
    placedA,
    placedB,
    unplacedA: Math.max(0, 1 - placedA),
    unplacedB: Math.max(0, 1 - placedB),
    maxCellWeight,
    maxAbsDelta,
  };
}

/** One factual sentence: each mix's largest cell and the cell that differs most. */
function summarizeFootprint(
  footprint: FootprintMatrixData,
  bandLabels: Record<SizeBand, string>,
  labelA: string,
  labelB: string,
): string {
  const all = MARKET_BUCKETS.flatMap((tier) =>
    SIZE_BANDS.map((band) => ({
      name: `${tier} ${bandLabels[band]}`,
      ...footprint.cells[tier][band],
    })),
  );
  // Ties keep the table's reading order: the first cell found wins.
  const largest = (value: (cell: (typeof all)[number]) => number) =>
    all.reduce((best, cell) => (value(cell) > value(best) ? cell : best));
  const topA = largest((cell) => cell.a);
  const topB = largest((cell) => cell.b);
  const shift = largest((cell) => Math.abs(cell.delta));
  const describe = (label: string, name: string, weight: number) =>
    weight > 0 ? `${label} ${name} (${formatPct1(weight)})` : `${label} nothing placed`;
  return `Largest cells: ${describe(labelA, topA.name, topA.a)}, ${describe(labelB, topB.name, topB.b)} · Biggest shift: ${shift.name} (${formatSignedDelta(shift.delta)}).`;
}

function largestShift<T extends { delta: number }>(rows: readonly T[]): T | null {
  let best: T | null = null;
  for (const row of rows) {
    if (best === null || Math.abs(row.delta) > Math.abs(best.delta)) best = row;
  }
  return best;
}

function highlightsOf(
  a: MixFacts,
  b: MixFacts,
  marketRows: readonly MarketCompareRow[],
  sizeRows: readonly SizeCompareRow[],
  breadth: CompareProfile["breadth"],
  feeDelta: number | null,
): ShiftHighlight[] {
  const out: ShiftHighlight[] = [];
  const pair = (x: number, y: number) =>
    `${a.label} ${formatPct1(x)} vs ${b.label} ${formatPct1(y)}`;

  const market = largestShift(marketRows);
  if (market && Math.abs(market.delta) >= HIGHLIGHT_FLOOR) {
    out.push({
      id: "market",
      label: `${market.bucket} exposure shift`,
      value: formatSignedDelta(market.delta),
      detail: pair(market.weightA, market.weightB),
    });
  }
  const size = largestShift(sizeRows);
  if (size && Math.abs(size.delta) >= HIGHLIGHT_FLOOR) {
    out.push({
      id: "size",
      label: `${size.label}-cap shift`,
      value: formatSignedDelta(size.delta),
      detail: pair(size.weightA, size.weightB),
    });
  }
  if (breadth && a.effective.core !== null && b.effective.core !== null) {
    out.push({
      id: "breadth",
      label: "Effective holdings",
      value:
        breadth.broader === "same"
          ? "Similar breadth"
          : `${breadth.factor.toFixed(1)}× broader`,
      detail: `${a.label} ${formatCount(Math.round(a.effective.core))} vs ${b.label} ${formatCount(Math.round(b.effective.core))}`,
    });
  }
  const feeA = a.fee;
  const feeB = b.fee;
  if (feeA?.average != null && feeB?.average != null && feeDelta !== null) {
    // An average never travels without the share of fund weight it describes
    // (D4, ADR-0030): two equal figures can cover very different amounts of money.
    const known = `${formatKnownShare(feeA.knownPct)} vs ${formatKnownShare(feeB.knownPct)}`;
    out.push({
      id: "fee",
      label: "Stated annual fee",
      value: `${formatFeeAverage(feeA.average)} vs ${formatFeeAverage(feeB.average)}`,
      detail: `Diff ${formatSignedDelta(feeDelta)} · known for ${known} of fund weight`,
    });
  }
  return out;
}

export function buildCompareProfile(input: {
  overlap: Overlap;
  entriesA: readonly FundWeight[];
  entriesB: readonly FundWeight[];
  fundsA: readonly FundDocument[];
  fundsB: readonly FundDocument[];
  countries: CompanyCountryMaps | null;
  sizes: CompanySizes | null;
  provider?: Provider;
  /** Release stamp, for effective-dated market tiers. */
  asOf?: string;
}): CompareProfile {
  const { overlap, countries, sizes, asOf } = input;
  const provider = input.provider ?? DEFAULT_PROVIDER;
  const [labelA, labelB] = mixLabels(input.entriesA, input.entriesB);
  const documents = documentsOf(input.fundsA, input.fundsB);
  const shared = { documents, countries, sizes, provider, asOf };
  const a = mixFacts({
    ...shared,
    label: labelA,
    ledger: overlap.ledgerA,
    entries: input.entriesA,
    funds: input.fundsA,
  });
  const b = mixFacts({
    ...shared,
    label: labelB,
    ledger: overlap.ledgerB,
    entries: input.entriesB,
    funds: input.fundsB,
  });

  const marketRows: MarketCompareRow[] =
    a.markets && b.markets
      ? MARKET_BUCKETS.map((bucket) => {
          const weightA = a.markets?.byTier[bucket] ?? 0;
          const weightB = b.markets?.byTier[bucket] ?? 0;
          return {
            bucket,
            label: MARKET_LONG[bucket],
            weightA,
            weightB,
            delta: weightA - weightB,
          };
        })
      : [];

  const byCode = new Map<string, { tier: CountryTier; a: number; b: number }>();
  if (a.split && b.split) {
    for (const country of a.split.countries) {
      byCode.set(country.code, { tier: country.tier, a: country.weight, b: 0 });
    }
    for (const country of b.split.countries) {
      const existing = byCode.get(country.code);
      if (existing) existing.b = country.weight;
      else byCode.set(country.code, { tier: country.tier, a: 0, b: country.weight });
    }
  }
  const countryShifts = [...byCode]
    .map(([code, value]) => ({
      code,
      tier: value.tier,
      weightA: value.a,
      weightB: value.b,
      delta: value.a - value.b,
    }))
    .filter((row) => Math.abs(row.delta) >= SHIFT_FLOOR)
    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta) || x.code.localeCompare(y.code))
    .slice(0, SHIFT_LIMIT);

  const bandLabels = { ...SIZE_BAND_LABELS, ...sizes?.band_labels };
  const sizeRows: SizeCompareRow[] =
    a.size && b.size
      ? SIZE_BANDS.map((band, index) => {
          const weightA = a.size?.rows[index]?.weight ?? 0;
          const weightB = b.size?.rows[index]?.weight ?? 0;
          return {
            band,
            label: bandLabels[band],
            weightA,
            weightB,
            delta: weightA - weightB,
          };
        })
      : [];

  const footprint =
    countries && sizes
      ? buildFootprint(
          overlap.ledgerA.rows,
          overlap.ledgerB.rows,
          countries,
          sizes,
          provider,
          asOf,
        )
      : null;

  let breadth: CompareProfile["breadth"] = null;
  const coreA = a.effective.core;
  const coreB = b.effective.core;
  if (coreA !== null && coreB !== null && coreA > 0 && coreB > 0) {
    const factor = Math.max(coreA, coreB) / Math.min(coreA, coreB);
    breadth = {
      factor,
      broader: factor < SAME_BREADTH ? "same" : coreA > coreB ? "A" : "B",
    };
  }

  let activeShare = 0;
  for (const row of overlap.rows) {
    const posA = Math.max(0, row.weightA);
    const posB = Math.max(0, row.weightB);
    activeShare += Math.abs(posA - posB) / 2;
  }

  const feeA = a.fee?.average ?? null;
  const feeB = b.fee?.average ?? null;
  const feeDelta = feeA !== null && feeB !== null ? feeA - feeB : null;

  return {
    a,
    b,
    marketRows,
    countryShifts,
    sizeRows,
    bandLabels,
    footprint,
    footprintSummary: footprint
      ? summarizeFootprint(footprint, bandLabels, labelA, labelB)
      : null,
    breadth,
    overlapPct: overlap.overlap,
    activeShare,
    overlapBand: bandOf(overlap.overlap),
    onlyA: overlap.onlyA,
    onlyB: overlap.onlyB,
    parts: overlapParts(overlap.rows),
    sharedPlacement: sharedPlacement(overlap, countries, sizes, provider, asOf),
    fundPairs: fundPairs(input.entriesA, input.entriesB, input.fundsA, input.fundsB),
    sharedCount: overlap.sharedCount,
    // The holdings tabs' own partition, so the fold's summary and its tabs agree.
    onlyACount: onlyRows(overlap.rows, "a").length,
    onlyBCount: onlyRows(overlap.rows, "b").length,
    unionCount: overlap.unionCount,
    feeDelta,
    hasNonEquity: 1 - a.equityShare > 0.015 || 1 - b.equityShare > 0.015,
    oldestOverall: oldestOf([a.oldest, b.oldest]),
    highlights: highlightsOf(a, b, marketRows, sizeRows, breadth, feeDelta),
  };
}

function blendFootprint(
  footprint: FootprintMatrixData,
  alpha: number,
  beta: number,
): BlendFootprint {
  const cells: Record<MarketBucket, Record<SizeBand, number>> = {
    US: emptyBandRecord(() => 0),
    DM: emptyBandRecord(() => 0),
    EM: emptyBandRecord(() => 0),
  };
  const rowTotals: Record<MarketBucket, number> = { US: 0, DM: 0, EM: 0 };
  const colTotals = emptyBandRecord(() => 0);
  let placed = 0;
  let maxCell = 0;
  for (const tier of MARKET_BUCKETS) {
    for (const band of SIZE_BANDS) {
      const cell = footprint.cells[tier][band];
      const value = alpha * cell.a + beta * cell.b;
      cells[tier][band] = value;
      rowTotals[tier] += value;
      colTotals[band] += value;
      placed += value;
      maxCell = Math.max(maxCell, value);
    }
  }
  return { cells, rowTotals, colTotals, placed, maxCell };
}

/**
 * The blend's holdings, `α·A + β·B`, in basis points before rounding: one row for each
 * share class of a fund, Mix A's rows first.
 */
function blendedFunds(
  entriesA: readonly FundWeight[],
  entriesB: readonly FundWeight[],
  alpha: number,
  beta: number,
): FundWeight[] {
  const combined = new Map<string, FundWeight>();
  const add = (entries: readonly FundWeight[], share: number) => {
    for (const entry of entries) {
      const part = entry.weight_bp * share;
      if (!(part > 0)) continue;
      const key = `${entry.ticker}:${classTickerOf(entry)}`;
      const row = combined.get(key);
      if (row) row.weight_bp += part;
      else combined.set(key, { ...entry, weight_bp: part });
    }
  };
  add(entriesA, alpha);
  add(entriesB, beta);
  return [...combined.values()];
}

/** A fund the blend holds in two classes, and the one a portfolio link keeps. */
interface MergedClass {
  fund: string;
  kept: string;
  dropped: string;
  tie: boolean;
}

/**
 * The blend as a portfolio can hold it: one class per fund. Where the two mixes bring two
 * classes of a fund, the class with more of the blend is kept, Mix A's on a tie (operator,
 * 2026-12-03). The two shares are compared as whole percents times basis points, so a tie
 * is exact rather than a matter of float rounding.
 */
function oneClassPerFund(
  rows: readonly FundWeight[],
  entriesA: readonly FundWeight[],
  entriesB: readonly FundWeight[],
  alphaPct: number,
): { funds: FundWeight[]; merged: MergedClass[] } {
  const byFund = new Map<string, FundWeight[]>();
  for (const row of rows) {
    byFund.set(row.ticker, [...(byFund.get(row.ticker) ?? []), row]);
  }
  const bpOf = (entries: readonly FundWeight[], ticker: string) =>
    entries.find((entry) => entry.ticker === ticker)?.weight_bp ?? 0;

  const merged: MergedClass[] = [];
  const funds: FundWeight[] = [];
  for (const [ticker, [first, second]] of byFund) {
    if (!first) continue;
    if (!second) {
      funds.push(first);
      continue;
    }
    // Two rows means one from each mix, and Mix A's was added first.
    const fromA = alphaPct * bpOf(entriesA, ticker);
    const fromB = (100 - alphaPct) * bpOf(entriesB, ticker);
    const [kept, dropped] = fromB > fromA ? [second, first] : [first, second];
    funds.push({ ...kept, weight_bp: first.weight_bp + second.weight_bp });
    merged.push({
      fund: ticker,
      kept: classTickerOf(kept),
      dropped: classTickerOf(dropped),
      tie: fromA === fromB,
    });
  }
  return { funds, merged };
}

/** The sentence beside the blend's X-Ray link when it could not keep every class. */
function classNote(merged: readonly MergedClass[], showsFee: boolean): string | null {
  if (merged.length === 0) return null;
  const each = merged
    .map(({ kept, dropped, tie }) => {
      const why = tie
        ? "Mix A’s class, at equal shares"
        : "the larger share of this blend";
      return `${kept} (${why}) also stands for the money in ${dropped}`;
    })
    .join("; ");
  const consequence = showsFee
    ? ", so the X-Ray’s fee can differ from the blended fee here"
    : "";
  return `A portfolio link holds one class per fund. In this one, ${each}${consequence}.`;
}

/**
 * A preview of holding `alphaPct` of Mix A and the rest of Mix B.
 *
 * Company weights are linear in the split, so markets, size and the footprint are exact
 * interpolations; concentration is not linear and is recomputed over the blended company
 * vector. The fee is D4's average over the blended fund weights — never an interpolation
 * of the two averages, which would be wrong whenever the two mixes know different shares
 * of their fees.
 */
export function computeBlend(input: {
  alphaPct: number;
  overlap: Overlap;
  entriesA: readonly FundWeight[];
  entriesB: readonly FundWeight[];
  fundsA: readonly FundDocument[];
  fundsB: readonly FundDocument[];
  profile: CompareProfile;
  sizes: CompanySizes | null;
}): BlendResult {
  const { overlap, profile, sizes } = input;
  const alphaPct = Math.max(0, Math.min(100, Math.round(input.alphaPct)));
  const alpha = alphaPct / 100;
  const beta = 1 - alpha;

  const companies: Array<{
    company_id: string;
    name: string;
    ticker: string | null;
    weight: number;
    sources: Array<{ weight: number }>;
  }> = [];
  let overlapWithA = 0;
  let overlapWithB = 0;
  for (const row of overlap.rows) {
    const posA = Math.max(0, row.weightA);
    const posB = Math.max(0, row.weightB);
    const blendedLong = alpha * posA + beta * posB;
    overlapWithA += Math.min(blendedLong, posA);
    overlapWithB += Math.min(blendedLong, posB);

    const weight = alpha * row.weightA + beta * row.weightB;
    if (weight <= 0) continue;
    companies.push({
      company_id: row.company_id,
      name: row.name,
      ticker: row.ticker,
      weight,
      sources: [{ weight: alpha * row.weightA }, { weight: beta * row.weightB }].filter(
        (source) => source.weight > 0,
      ),
    });
  }

  const unmappedA = overlap.ledgerA.unmapped;
  const unmappedB = overlap.ledgerB.unmapped;
  const effective = effectiveHoldings({
    companies,
    unmatchedWeight:
      alpha * unmappedA.securities_weight + beta * unmappedB.securities_weight,
    unmatchedPositions: Math.max(
      alpha > 0 ? unmappedA.securities_with_weight : 0,
      beta > 0 ? unmappedB.securities_with_weight : 0,
    ),
    excludedNonCompanyWeight:
      alpha * unmappedA.cash_and_derivatives_weight +
      beta * unmappedB.cash_and_derivatives_weight,
  });

  const { a, b } = profile;
  const mix = (x: number, y: number) => alpha * x + beta * y;

  const markets =
    a.markets && b.markets
      ? marketWeights({
          US: mix(a.markets.byTier.US, b.markets.byTier.US),
          DM: mix(a.markets.byTier.DM, b.markets.byTier.DM),
          EM: mix(a.markets.byTier.EM, b.markets.byTier.EM),
        })
      : null;

  let countryCount: number | null = null;
  if (a.split && b.split) {
    const byCode = new Map<string, number>();
    for (const country of a.split.countries) {
      byCode.set(country.code, alpha * country.weight);
    }
    for (const country of b.split.countries) {
      byCode.set(country.code, (byCode.get(country.code) ?? 0) + beta * country.weight);
    }
    countryCount = countCountries(byCode.values());
  }

  const size = sizes ? computeSizeSplit({ rows: companies.map(asRow) }, sizes) : null;

  const funds = blendedFunds(input.entriesA, input.entriesB, alpha, beta);
  const fee = feeOf(funds, documentsOf(input.fundsA, input.fundsB));
  const held = oneClassPerFund(funds, input.entriesA, input.entriesB, alphaPct);
  const link = scaleToWhole(held.funds).filter((entry) => entry.weight_bp > 0);
  const linked = held.merged.filter(({ fund }) =>
    link.some((entry) => entry.ticker === fund),
  );

  return {
    alphaPct,
    betaPct: 100 - alphaPct,
    effective,
    ...concentrationOf(companies, effective),
    markets,
    nonUs: markets ? markets.byTier.DM + markets.byTier.EM : null,
    countryCount,
    ...sizeFigures(size),
    fee,
    equityShare: mix(a.equityShare, b.equityShare),
    coverage: mix(a.coverage, b.coverage),
    oldest: oldestOf([alpha > 0 ? a.oldest : null, beta > 0 ? b.oldest : null]),
    overlapWithA,
    overlapWithB,
    footprint: profile.footprint ? blendFootprint(profile.footprint, alpha, beta) : null,
    xrayHref: `/#${encodePortfolio({ mode: "bp", entries: fundEntries(link) })}`,
    xrayClassNote: classNote(linked, typeof fee?.average === "number"),
  };
}

/** A blended company in the shape the size split reads. */
function asRow(company: {
  company_id: string;
  name: string;
  ticker: string | null;
  weight: number;
}): LedgerRow {
  return {
    company_id: company.company_id,
    name: company.name,
    ticker: company.ticker,
    country: null,
    weight: company.weight,
    benchmark_weight: null,
    holder_count: 0,
    held_directly: false,
    sources: [],
  };
}
