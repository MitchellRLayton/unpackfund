/**
 * The portfolio lives in `location.hash`, and nowhere else.
 *
 * Browsers do not send the fragment in an HTTP request, which is the whole
 * privacy guarantee: the portfolio never reaches a server or its logs. The format
 * is `#v3.<base64url>`, versioned because an old link must either decode exactly or
 * be refused — never partially guessed at, since a dropped holding is a wrong
 * answer rather than a smaller one (`static-xray-frontend` §4).
 *
 * Version history, and why each version exists rather than a flag on the last one:
 *
 * - **v1** `[[ticker, weight_bp], …]` — funds only, percentages only.
 * - **v2** `{"a": […], "b": […]}` — two portfolios for `/compare`. A v1 decoder must
 *   not half-read it and show one side of a comparison as the whole answer.
 * - **v4** v3 with an optional fourth element on a fund entry, the share class the visitor
 *   typed: `[ "f", "VOO", 4000, "VFIAX" ]`. The key stays the series' published ticker
 *   (every document and holdings lookup is by it) and the class is what the fund's
 *   expense ratio is read for, so a portfolio of mutual-fund classes is not shown the
 *   ETF class's fee (T-0052 phase 3). **Written only when some entry carries a class**:
 *   a portfolio with none is still v3, byte for byte, so every existing link and every
 *   class-less link stays readable by an older bundle. A v3 payload with a fourth
 *   element is refused, never half-read.
 * - **v5** v2 with an optional third element on a fund, the share class the visitor typed:
 *   `{"a": [["VOO", 10000, "VFIAX"]], "b": […]}` (ADR-0030, 2026-12-03). **Written only when
 *   a fund in a two-sided comparison carries a class**: without one the link is still v2,
 *   byte for byte. A one-sided comparison with a class is a portfolio with a class, so it is
 *   written as v4. A v2 payload with a third element is refused, never half-read.
 * - **v3** `[mode, [[kind, key, amount], …]]` — the portfolio gained direct
 *   holdings, cash, and a dollars-vs-percent toggle (ADR-0014; operator decision
 *   2026-11-01). The **mode is part of the link**: a `$` portfolio stores cents and
 *   a `%` portfolio stores basis points, and re-interpreting one as the other would
 *   silently multiply every weight by 100.
 *
 * v1 and v2 still decode, forever, into the fund-only portfolio they always meant.
 * `/compare` goes on writing them for comparisons that carry no class.
 *
 * **The array order is the visitor's order.** The builder used to sort entries by
 * kind and key on both encode and decode, so a portfolio came back alphabetical and
 * a typed list could never be read the way it was typed. The order is now part of
 * the portfolio: it is what the builder shows, what the visitor can drag, and what
 * the link reproduces. Two portfolios that differ only in order are different
 * links, which is correct — the order is information the visitor supplied.
 */

import { allocateBasisPoints } from "./portfolio-weights";
import {
  CASH_KEY,
  FULL_ALLOCATION_BP,
  type EntryKind,
  type EntryMode,
  type FundWeight,
  type Portfolio,
  type PortfolioEntry,
} from "./types";

export const FRAGMENT_VERSION = "v3";
/** v3 plus the share class a fund was typed as. Written only when an entry has one. */
export const CLASS_VERSION = "v4";
/** Funds only, percentages only. Read, never written. */
export const LEGACY_VERSION = "v1";
/** Two portfolios, funds only. Read, and still written by `/compare`. */
export const COMPARE_VERSION = "v2";
/** v2 plus the share class a fund was typed as. Written only when a fund has one. */
export const COMPARE_CLASS_VERSION = "v5";
export const MAX_FRAGMENT_CHARS = 2000;

/** A `$` portfolio is capped at $100bn of entries; nobody's list is longer. */
const MAX_CENTS = 10_000_000_000_00;
/** A `%` portfolio entry cannot exceed the whole allocation. */
const MAX_BP = FULL_ALLOCATION_BP;

export type DecodeFailure =
  "empty" | "too-long" | "unknown-version" | "malformed" | "invalid-entry";

export type DecodeResult =
  | { ok: true; portfolio: Portfolio; complete: boolean }
  | { ok: false; reason: DecodeFailure };

const TICKER_RE = /^[A-Z0-9][A-Z0-9.-]{0,9}$/;

const KIND_CODE: Record<EntryKind, string> = {
  fund: "f",
  security: "s",
  cash: "c",
};
const CODE_KIND: Record<string, EntryKind> = {
  f: "fund",
  s: "security",
  c: "cash",
};

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(encoded: string): string {
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** The entries' total in their own unit: basis points, or cents. */
export function totalAmount(entries: PortfolioEntry[]): number {
  return entries.reduce((sum, entry) => sum + entry.amount, 0);
}

/**
 * Whether the portfolio accounts for all of itself.
 *
 * Percentage mode must reach exactly 100% — an unallocated remainder is an
 * incomplete portfolio and the view says so. Dollar mode is complete as soon as it
 * has one non-zero amount: the visitor's dollars *are* the total.
 */
export function isComplete(mode: EntryMode, entries: PortfolioEntry[]): boolean {
  if (entries.length === 0) return false;
  const total = totalAmount(entries);
  if (mode === "usd") return total > 0;
  return total === FULL_ALLOCATION_BP;
}

export function encodePortfolio(portfolio: Portfolio): string {
  // No sorting: the entries are written in the order the visitor sees them, which
  // is also the order they will see when the link is opened again.
  const withClass = portfolio.entries.some((entry) => entry.cls !== undefined);
  const payload = [
    portfolio.mode,
    portfolio.entries.map((entry) =>
      entry.cls === undefined
        ? [KIND_CODE[entry.kind], entry.key, entry.amount]
        : [KIND_CODE[entry.kind], entry.key, entry.amount, entry.cls],
    ),
  ];
  return `${withClass ? CLASS_VERSION : FRAGMENT_VERSION}.${toBase64Url(JSON.stringify(payload))}`;
}

/** One entry array, validated against the mode it claims and the version's shape. */
function isEntry(
  value: unknown,
  mode: EntryMode,
  allowClass: boolean,
): value is [string, string, number] | [string, string, number, string] {
  if (!Array.isArray(value)) return false;
  if (value.length !== 3 && !(allowClass && value.length === 4)) return false;
  const [code, key, amount, cls] = value;
  if (typeof code !== "string" || !(code in CODE_KIND)) return false;
  if (typeof key !== "string") return false;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 0) return false;
  const ceiling = mode === "bp" ? MAX_BP : MAX_CENTS;
  if (amount > ceiling) return false;
  if (value.length === 4) {
    // A class belongs to a fund the visitor typed by its class ticker: never a stock or
    // cash, never the fund's own key (that is no class at all), always a ticker.
    if (CODE_KIND[code] !== "fund") return false;
    if (typeof cls !== "string" || !TICKER_RE.test(cls) || cls === key) return false;
  }
  // `CASH` is a reserved key: cash is a kind, never a symbol. An entry that claimed
  // the reserved word under another kind would be counted twice — once as cash and
  // once as a company-less holding — so the format refuses it outright.
  if (key === CASH_KEY) return CODE_KIND[code] === "cash";
  if (CODE_KIND[code] === "cash") return false;
  return TICKER_RE.test(key);
}

function parsePortfolioEntries(
  raw: unknown,
  mode: EntryMode,
  allowClass = false,
): PortfolioEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const entries: PortfolioEntry[] = [];
  let cash = 0;
  for (const value of raw) {
    if (!isEntry(value, mode, allowClass)) return null;
    const [code, key, amount, cls] = value as [
      string,
      string,
      number,
      string | undefined,
    ];
    // `code` was validated against CODE_KIND by `isEntry`, so the lookup holds;
    // the annotation makes that explicit rather than leaving an `undefined` in the
    // type of every downstream entry.
    const kind = CODE_KIND[code] as EntryKind;
    const identity = `${kind}:${key}`;
    if (seen.has(identity)) return null;
    seen.add(identity);
    if (kind === "cash") {
      cash += 1;
      if (cash > 1) return null;
    }
    entries.push(cls === undefined ? { kind, key, amount } : { kind, key, amount, cls });
  }
  // A percentage total above 100% is read, not refused. Ten rows are edited one at a
  // time, so the visitor is past the whole for as long as it takes to lower the next
  // row; imposing a split on their behalf is the rebalancing the builder stopped doing
  // (2026-11-02, operator's instruction), and refusing the *link* would throw away the
  // numbers on screen at the next reload. What an over-100 portfolio may not do is
  // answer for the numbers: `isComplete` is exact, so the ledger says the percentages
  // do not add up and the builder's link to it waits for exactly 100% (`LedgerView`,
  // `PortfolioBuilder`).
  // Payload order, not sorted: the link is the portfolio's order (see the header).
  return entries;
}

export interface Comparison {
  a: FundWeight[];
  b: FundWeight[];
}

export type CompareDecodeResult =
  | {
      ok: true;
      portfolio: Portfolio;
      a: FundWeight[];
      b: FundWeight[];
      completeA: boolean;
      completeB: boolean;
    }
  | { ok: false; reason: DecodeFailure };

/** Read the version and payload of a hash, without interpreting the payload. */
function split(hash: string): { version: string; payload: string } | DecodeFailure {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (raw.length === 0) return "empty";
  if (raw.length > MAX_FRAGMENT_CHARS) return "too-long";
  const dot = raw.indexOf(".");
  if (dot < 0) return "malformed";
  return { version: raw.slice(0, dot), payload: raw.slice(dot + 1) };
}

function decodePayload(payload: string): unknown {
  try {
    return JSON.parse(fromBase64Url(payload));
  } catch {
    return undefined;
  }
}

/**
 * A funds-only list, `[[ticker, weight_bp], …]`: the v1 payload and each side of v2. Under
 * v5 a fund may carry a third element, the class it was typed as.
 */
function parseFundList(values: unknown, allowClass = false): PortfolioEntry[] | null {
  if (!Array.isArray(values)) return null;
  const seen = new Set<string>();
  const entries: PortfolioEntry[] = [];
  for (const value of values) {
    if (!Array.isArray(value)) return null;
    if (value.length !== 2 && !(allowClass && value.length === 3)) return null;
    const [ticker, weightBp, cls] = value;
    if (typeof ticker !== "string" || !TICKER_RE.test(ticker)) return null;
    if (
      typeof weightBp !== "number" ||
      !Number.isInteger(weightBp) ||
      weightBp < 0 ||
      weightBp > FULL_ALLOCATION_BP
    ) {
      return null;
    }
    if (seen.has(ticker)) return null;
    seen.add(ticker);
    if (value.length === 2) {
      entries.push({ kind: "fund", key: ticker, amount: weightBp });
      continue;
    }
    if (typeof cls !== "string" || !TICKER_RE.test(cls) || cls === ticker) return null;
    entries.push({ kind: "fund", key: ticker, amount: weightBp, cls });
  }
  return entries;
}

/** One fund of a comparison, keeping the class it was typed as when it has one. */
function fundWeight(entry: PortfolioEntry, weightBp: number): FundWeight {
  const weight = { ticker: entry.key, weight_bp: weightBp };
  return entry.cls === undefined ? weight : { ...weight, cls: entry.cls };
}

/** A comparison's funds as portfolio entries, the class carried across. */
export function fundEntries(weights: readonly FundWeight[]): PortfolioEntry[] {
  return weights.map(({ ticker, weight_bp, cls }) => {
    const entry: PortfolioEntry = { kind: "fund", key: ticker, amount: weight_bp };
    return cls === undefined ? entry : { ...entry, cls };
  });
}

/** The fund-only view of a portfolio, which is what `/compare` renders. */
export function fundWeights(portfolio: Portfolio): FundWeight[] {
  const funds = portfolio.entries.filter((entry) => entry.kind === "fund");
  if (portfolio.mode === "bp") {
    return funds.map((entry) => fundWeight(entry, entry.amount));
  }
  const total = totalAmount(portfolio.entries);
  if (total <= 0) return [];
  const fundSum = funds.reduce((sum, entry) => sum + entry.amount, 0);
  const targetBp = Math.round((fundSum * FULL_ALLOCATION_BP) / total);
  const bps = allocateBasisPoints(
    funds.map((entry) => entry.amount),
    total,
    targetBp,
  );
  return funds.map((entry, index) => fundWeight(entry, bps[index] ?? 0));
}

/**
 * Accepts a raw hash (`#v1.…` to `#v5.…`) or a bare fragment and returns the portfolio
 * plus both comparison sides.
 */
export function decodeComparison(hash: string): CompareDecodeResult {
  const head = split(hash);
  if (typeof head === "string") return { ok: false, reason: head };

  if (head.version === FRAGMENT_VERSION || head.version === CLASS_VERSION) {
    const payload = decodePayload(head.payload);
    if (payload === undefined) return { ok: false, reason: "malformed" };
    if (!Array.isArray(payload) || payload.length !== 2) {
      return { ok: false, reason: "malformed" };
    }
    const [mode, rawEntries] = payload as [unknown, unknown];
    if (mode !== "bp" && mode !== "usd") return { ok: false, reason: "malformed" };
    const entries = parsePortfolioEntries(
      rawEntries,
      mode,
      head.version === CLASS_VERSION,
    );
    if (!entries) return { ok: false, reason: "invalid-entry" };
    if (entries.length === 0) return { ok: false, reason: "empty" };
    const portfolio: Portfolio = { mode, entries };
    return {
      ok: true,
      portfolio,
      a: fundWeights(portfolio),
      b: [],
      completeA: isComplete(mode, entries),
      completeB: false,
    };
  }

  if (head.version === LEGACY_VERSION) {
    const payload = decodePayload(head.payload);
    if (payload === undefined) return { ok: false, reason: "malformed" };
    const entries = parseFundList(payload);
    if (!entries) return { ok: false, reason: "invalid-entry" };
    if (entries.length === 0) return { ok: false, reason: "empty" };
    const portfolio: Portfolio = { mode: "bp", entries };
    return {
      ok: true,
      portfolio,
      a: fundWeights(portfolio),
      b: [],
      completeA: isComplete("bp", entries),
      completeB: false,
    };
  }

  if (head.version !== COMPARE_VERSION && head.version !== COMPARE_CLASS_VERSION) {
    return { ok: false, reason: "unknown-version" };
  }

  const parsed = decodePayload(head.payload) as { a?: unknown; b?: unknown } | undefined;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "malformed" };
  }
  const allowClass = head.version === COMPARE_CLASS_VERSION;
  const a = parseFundList(parsed.a ?? [], allowClass);
  const b = parseFundList(parsed.b ?? [], allowClass);
  if (!a || !b) return { ok: false, reason: "invalid-entry" };
  // Either side may be empty: `/compare` starts with nothing and lets a visitor fill
  // B first. Only a link with no funds on either side is the empty view.
  if (a.length === 0 && b.length === 0) return { ok: false, reason: "empty" };
  const portfolio: Portfolio = { mode: "bp", entries: a };
  return {
    ok: true,
    portfolio,
    a: fundWeights(portfolio),
    b: fundWeights({ mode: "bp", entries: b }),
    completeA: isComplete("bp", a),
    completeB: isComplete("bp", b),
  };
}

/** The single-portfolio view of a hash: whichever version it came from. */
export function decodePortfolio(hash: string): DecodeResult {
  const result = decodeComparison(hash);
  if (!result.ok) return { ok: false, reason: result.reason };
  return {
    ok: true,
    portfolio: result.portfolio,
    complete: result.completeA,
  };
}

/**
 * The comparison hash. `/compare` is a funds-only surface at basis points, and a link
 * opened on `/x` shows side A. Without a share class it is v1 or v2, as it always was;
 * with one it is v4 (one side) or v5 (two).
 */
export function encodeComparison(a: FundWeight[], b: FundWeight[]): string {
  // No sorting, for the same reason `encodePortfolio` has none: the order is the
  // visitor's. This writer used to alphabetise both sides, so `/compare` re-ordered
  // the funds the moment it wrote the link — a list typed VTI, VXUS, BND came back
  // BND, VTI, VXUS on the next render, and the two pages disagreed about whether
  // order is data. It is (see the header), so the comparison keeps it too.
  const withClass = [...a, ...b].some((entry) => entry.cls !== undefined);
  const tuple = ({ ticker, weight_bp, cls }: FundWeight) =>
    cls === undefined ? [ticker, weight_bp] : [ticker, weight_bp, cls];
  const sideA = a.map(tuple);
  const sideB = b.map(tuple);
  if (sideB.length === 0) {
    return withClass
      ? encodePortfolio({ mode: "bp", entries: fundEntries(a) })
      : `${LEGACY_VERSION}.${toBase64Url(JSON.stringify(sideA))}`;
  }
  const version = withClass ? COMPARE_CLASS_VERSION : COMPARE_VERSION;
  return `${version}.${toBase64Url(JSON.stringify({ a: sideA, b: sideB }))}`;
}

/** The URL to share: origin, path, and the fragment. No query, no shortener. */
export function shareUrl(base: string, portfolio: Portfolio): string {
  const [path] = base.split("#");
  return `${path}#${encodePortfolio(portfolio)}`;
}

/**
 * Equal weights for `count` funds, as integers, summing to exactly 10,000.
 *
 * The remainder goes to the first entries rather than being dropped, because a
 * portfolio that silently totals 9,999 bp would render a 0.01% ghost row.
 */
export function equalWeights(tickers: string[]): PortfolioEntry[] {
  if (tickers.length === 0) return [];
  const base = Math.floor(FULL_ALLOCATION_BP / tickers.length);
  const remainder = FULL_ALLOCATION_BP - base * tickers.length;
  return tickers.map((ticker, index) => ({
    kind: "fund" as const,
    key: ticker,
    amount: base + (index < remainder ? 1 : 0),
  }));
}
