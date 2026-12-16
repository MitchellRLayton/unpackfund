import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { withEffective } from "@/lib/testing/ledger";
import type {
  FundDocument,
  Ledger,
  LedgerRow,
  LedgerSource,
  PortfolioEntry,
  ReleaseDescriptor,
} from "@/lib/types";
import type { WorkspaceModel } from "@/lib/use-workspace";

import { OverlapLens } from "./OverlapLens";

/**
 * The Overlap lens against four funds worked out by hand. Each fund holds 25% of the
 * portfolio, and its holdings are eighths, so every share below is exact in binary and
 * no expected value depends on rounding.
 *
 * Share of each fund's own value, by company:
 *
 *   AAA  c1 4/8  c2 2/8  c3 2/8
 *   BBB  c1 4/8  c2 2/8  c8 2/8
 *   CCC  c1 4/8  c4 2/8  c5 2/8
 *   DDD  c6 4/8  c4 2/8  c7 2/8
 *
 * Overlap is Σ min over companies, so:
 *
 *   AAA–BBB  4/8 + 2/8             = 75%   (exactly on the Very high edge)
 *   AAA–CCC  4/8                   = 50%   (exactly on the High edge)
 *   BBB–CCC  4/8                   = 50%
 *   CCC–DDD  min(2/8, 2/8) on c4   = 25%   (Moderate)
 *   AAA–DDD  none shared           =  0%   (Low)
 *   BBB–DDD  none shared           =  0%
 *
 * Countries: every company is US except c6 and c7 (Ireland, developed). AAA, BBB and CCC
 * are therefore mostly US and DDD is mostly developed (c6 + c7 = 6/8).
 */

const FUND_WEIGHT = 0.25;
const SHARES: Record<string, Record<string, number>> = {
  AAA: { c1: 4 / 8, c2: 2 / 8, c3: 2 / 8 },
  BBB: { c1: 4 / 8, c2: 2 / 8, c8: 2 / 8 },
  CCC: { c1: 4 / 8, c4: 2 / 8, c5: 2 / 8 },
  DDD: { c6: 4 / 8, c4: 2 / 8, c7: 2 / 8 },
};
const COUNTRIES: Record<string, string> = {
  c1: "US",
  c2: "US",
  c3: "US",
  c4: "US",
  c5: "US",
  c8: "US",
  c6: "IE",
  c7: "IE",
};

const TICKERS = Object.keys(SHARES);

function fund(ticker: string, fee: number | null): FundDocument {
  return {
    schema_version: 1,
    ticker,
    fund_id: `S${ticker}`,
    name: `${ticker} Fund`,
    issuer: "Issuer",
    as_of: "2026-06-30",
    filed_at: "2026-08-28",
    lag_days: 59,
    source: "SEC N-PORT",
    source_url: `https://www.sec.gov/${ticker}`,
    coverage_pct: 90,
    holdings: [],
    metrics: { hhi: 0, hhi_pct2: 0, effective_n: 0, top10_pct: 0 },
    warnings: [],
    ...(fee === null
      ? {}
      : {
          fees: {
            classes: {
              [ticker]: {
                class_id: null,
                total: fee,
                net: null,
                waiver: null,
                basis: "no-waiver-stated",
                prospectus_date: "2026-04-29",
                filed_at: "2026-04-30",
                form: "485BPOS",
                source_url: "https://www.sec.gov/Archives/edgar/data/1/x.htm",
              },
            },
          },
        }),
  } as unknown as FundDocument;
}

// Only AAA and BBB (the Very high pair) and CCC (half of two High pairs) state a fee;
// DDD states none, so no pair that includes it can print one.
const FUNDS = [
  fund("AAA", 0.0003),
  fund("BBB", 0.001),
  fund("CCC", 0.0005),
  fund("DDD", null),
];

function ledgerRows(): LedgerRow[] {
  const companies = new Map<string, LedgerSource[]>();
  for (const ticker of TICKERS) {
    for (const [company, share] of Object.entries(SHARES[ticker] ?? {})) {
      const sources = companies.get(company) ?? [];
      sources.push({ kind: "fund", ref: ticker, weight: FUND_WEIGHT * share });
      companies.set(company, sources);
    }
  }
  return [...companies].map(([company, sources]) => ({
    company_id: company,
    name: `Company ${company}`,
    ticker: company.toUpperCase(),
    country: COUNTRIES[company] ?? null,
    weight: sources.reduce((sum, source) => sum + source.weight, 0),
    benchmark_weight: null,
    holder_count: sources.length,
    held_directly: false,
    sources,
  }));
}

function buildModel(): WorkspaceModel {
  const rows = ledgerRows();
  const ledger: Ledger = withEffective({
    rows,
    metrics: {
      hhi: 0.1,
      effective_n: 10,
      top10: 1,
      covered_weight_pct: 100,
      resolved_weight: 1,
      suppressed_weight: 0,
      invested_weight: 1,
      cash_weight: 0,
      unallocated_weight: 0,
    },
    benchmark: null,
    funds: [],
    oldest_as_of: "2026-06-30",
    max_lag_days: 59,
    unmapped: {
      positions: 0,
      positions_with_weight: 0,
      securities_with_weight: 0,
      securities_weight: 0,
      cash_and_derivatives_with_weight: 0,
      cash_and_derivatives_weight: 0,
      securities_by_country: {},
    },
  });
  const entries: PortfolioEntry[] = TICKERS.map((key) => ({
    kind: "fund",
    key,
    amount: 2500,
  }));

  return {
    ready: true,
    problem: null,
    release: { status: "ready", data: {} as ReleaseDescriptor },
    releaseAsOf: "2026-11-02.7",
    portfolio: {
      entries,
      mode: "percent",
      ready: true,
      problem: null,
      total: 10_000,
      complete: true,
      unallocatedBp: 0,
      overBp: 0,
    },
    split: {
      fundWeights: Object.fromEntries(TICKERS.map((ticker) => [ticker, FUND_WEIGHT])),
      direct: [],
      cash: 0,
      invested: 1,
      unallocated: 0,
    },
    funds: FUNDS,
    pendingFunds: [],
    fundsError: null,
    securities: { rows: new Map(), pending: [], error: null },
    countries: { ...COUNTRIES },
    benchmark: null,
    ledger,
    ledgerError: null,
    ledgerMode: "worker",
    durationMs: 1,
    hasHoldings: true,
    hasEntries: true,
    complete: true,
    lens: "overlap",
    setLens: () => {},
    companyId: null,
    openCompany: () => {},
    fundByTicker: new Map(FUNDS.map((document) => [document.ticker, document])),
    countryOf: (companyId: string) => COUNTRIES[companyId] ?? null,
  } as unknown as WorkspaceModel;
}

const MODEL = buildModel();
const PAIR_ORDER = ["AAA↔BBB", "AAA↔CCC", "BBB↔CCC", "CCC↔DDD", "AAA↔DDD", "BBB↔DDD"];

/** The "AAA↔BBB" text of every row in the All pairs table, in the order shown. */
function pairRows(): string[] {
  const table = screen.getByRole("table", { name: /pairs of your funds|every pair/i });
  return within(table)
    .getAllByRole("row")
    .slice(1)
    .map((tableRow) => within(tableRow).getAllByRole("rowheader")[0]?.textContent ?? "")
    .map((text) => text.replace(/\s+/g, "").replace(/·.*$/, ""));
}

describe("the Overlap lens (operator's variant A plus the stacked table)", () => {
  afterEach(cleanup);

  it("runs top to bottom: headline, cards, reading note, all pairs, stacked companies", () => {
    const html = renderToStaticMarkup(<OverlapLens model={MODEL} />);
    const order = [
      "AAA and BBB hold 75.00% of their value in the same companies.",
      "Highest overlap",
      "How to read overlap",
      ">All pairs<",
      ">Most stacked companies<",
    ].map((needle) => html.indexOf(needle));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    // The stacked table is the last thing on the lens, and it appears once.
    expect(html.split(">Most stacked companies<")).toHaveLength(2);
    expect(html.lastIndexOf("</table>")).toBeGreaterThan(
      html.indexOf(">Most stacked companies<"),
    );
    expect(html).not.toMatch(/NaN|undefined/);
  });

  it("prints the three cards from the worked numbers", () => {
    const html = renderToStaticMarkup(<OverlapLens model={MODEL} />);
    expect(html).toContain("Highest overlap");
    // 75% is on the Very high edge, so the top pair is Very high / near-duplicates.
    expect(html).toContain("75.00%");
    expect(html).toContain("near-duplicates");
    // 0.25 + 0.25 of the mix.
    expect(html).toContain("Together 50.00% of your mix.");
    // The least-overlapping pair that shares a dominant market is AAA–CCC at 50%
    // (AAA–BBB is 75%, BBB–CCC ties and sorts after it); DDD is the only developed fund.
    expect(html).toContain("Most distinct same-market pair");
    expect(html).toContain("Same market: both mostly United States.");
    // The breadth card names both counts and never a verdict.
    expect(html).toContain("Overlap\u2019s effect on breadth");
    expect(html).toMatch(/behaves like \d+ equally weighted companies/);
  });

  it("leaves the reading note closed and states what a band does not mean", () => {
    const html = renderToStaticMarkup(<OverlapLens model={MODEL} />);
    const details = html.match(/<details[^>]*>/)?.[0] ?? "";
    expect(details).not.toContain("open");
    for (const gloss of [
      "Near-duplicates",
      "Heavy shared core",
      "Partial overlap",
      "Distinct holdings",
    ]) {
      expect(html).toContain(gloss);
    }
    expect(html).toContain("not a reason to keep or change either one");
    expect(html).toContain("does not mean low price correlation");
    expect(html).toContain('href="/methodology#overlap"');
  });

  it("gives no advice: the copy describes holdings and never says what to do", () => {
    const html = renderToStaticMarkup(<OverlapLens model={MODEL} />);
    for (const phrase of [
      "you should",
      "consider selling",
      "consider replacing",
      "best fund",
      "redundant",
      "wasteful",
      "diversif",
    ]) {
      expect(html.toLowerCase()).not.toContain(phrase);
    }
  });

  it("lists every pair, largest overlap first, with its band", () => {
    render(<OverlapLens model={MODEL} />);
    const table = screen.getByRole("table", { name: /every pair of your funds/i });
    const bodyRows = within(table).getAllByRole("row").slice(1);
    expect(bodyRows).toHaveLength(6);
    const bands = bodyRows.map((tableRow) => {
      const cells = within(tableRow).getAllByRole("cell");
      return `${within(tableRow).getAllByRole("rowheader")[0]?.textContent?.replace(/\s+/g, "")}|${cells[0]?.textContent}|${cells[1]?.textContent}`;
    });
    expect(bands).toEqual([
      "AAA↔BBB|75.00%|Very high",
      "AAA↔CCC|50.00%|High",
      "BBB↔CCC|50.00%|High",
      "CCC↔DDD|25.00%|Moderate",
      "AAA↔DDD|0.00%|Low",
      "BBB↔DDD|0.00%|Low",
    ]);
  });

  it("prints the fees only on the Very high pair, and only when both are stated", () => {
    const html = renderToStaticMarkup(<OverlapLens model={MODEL} />);
    // 0.0003 → 0.03%, 0.001 → 0.10%; the difference is 0.0007 → 0.07%.
    expect(html).toContain("Stated fees: AAA 0.03%, BBB 0.10% (difference 0.07% a year)");
    // AAA–CCC and BBB–CCC are High and both funds state a fee, but a High pair prints none.
    expect(html.split("Stated fees:")).toHaveLength(2);
  });

  it("links each pair to /compare with each fund alone at 100%", () => {
    render(<OverlapLens model={MODEL} />);
    const links = screen.getAllByRole("link", { name: /^Compare →?\s*(AAA|BBB|CCC)/ });
    expect(links).toHaveLength(6);
    const first = links[0]?.getAttribute("href") ?? "";
    expect(first).toMatch(/^\/compare\/?#v2\./);
    expect(links[0]?.textContent).toContain("AAA with BBB");
  });

  it("opens a pair as a document load, so /compare reads the new link", () => {
    // A client-side route change writes history without a fragment event, and the
    // fragment store would hand /compare the portfolio this page had already read.
    const router = {
      push: vi.fn(() => Promise.resolve(true)),
      replace: vi.fn(() => Promise.resolve(true)),
      prefetch: vi.fn(() => Promise.resolve()),
      asPath: "/x/",
    };
    render(
      <RouterContext.Provider value={router as never}>
        <OverlapLens model={MODEL} />
      </RouterContext.Provider>,
    );
    const link = screen.getAllByRole("link", { name: /^Compare →?\s*(AAA|BBB|CCC)/ })[0]!;
    const click = createEvent.click(link, { button: 0 });
    fireEvent(link, click);
    expect(router.push).not.toHaveBeenCalled();
    expect(click.defaultPrevented).toBe(false);
  });

  it("filters to Very high & high pairs", () => {
    render(<OverlapLens model={MODEL} />);
    fireEvent.click(screen.getByRole("button", { name: /^Very high & high \(3\)$/ }));
    expect(pairRows()).toEqual(PAIR_ORDER.slice(0, 3));
    expect(
      screen
        .getByRole("button", { name: /^Very high & high/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("filters to same-market pairs, smallest overlap first", () => {
    render(<OverlapLens model={MODEL} />);
    // AAA, BBB and CCC are mostly US; DDD is mostly developed, so three pairs qualify.
    fireEvent.click(
      screen.getByRole("button", { name: /^Same-market, lowest first \(3\)$/ }),
    );
    expect(pairRows()).toEqual(["AAA↔CCC", "BBB↔CCC", "AAA↔BBB"]);
    fireEvent.click(screen.getByRole("button", { name: /^All \(6\)$/ }));
    expect(pairRows()).toEqual(PAIR_ORDER);
  });

  it("ends with the companies held by the most funds, then by weight, then by id", () => {
    render(<OverlapLens model={MODEL} />);
    const table = screen.getByRole("table", {
      name: /companies held by the most of your funds/i,
    });
    const rows = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((tableRow) => {
        const cells = within(tableRow).getAllByRole("cell");
        return [
          within(tableRow).getByRole("rowheader").textContent,
          cells[0]?.textContent,
          cells[1]?.textContent?.replace(/\s+/g, ""),
          cells[2]?.textContent,
        ];
      });
    // c1 is held by AAA, BBB and CCC at 3 × 0.25 × 0.5 = 37.50%. c2 (AAA, BBB) and
    // c4 (CCC, DDD) each hold 2 × 0.25 × 0.25 = 12.50%, so the id puts c2 first.
    expect(rows).toEqual([
      ["Company c1 C1", "3", "AAABBBCCC", "37.50%"],
      ["Company c2 C2", "2", "AAABBB", "12.50%"],
      ["Company c4 C4", "2", "CCCDDD", "12.50%"],
    ]);
  });

  it("sorts the pair table from its headers, both ways, and says which way", () => {
    render(<OverlapLens model={MODEL} />);
    const header = (name: RegExp) => screen.getByRole("columnheader", { name });
    // Opens on Overlap, largest first.
    expect(header(/^Overlap/).getAttribute("aria-sort")).toBe("descending");
    expect(header(/^Pair\b(?!’)/).getAttribute("aria-sort")).toBe("none");

    // Pair: A to Z first, then Z to A.
    fireEvent.click(within(header(/^Pair\b(?!’)/)).getByRole("button"));
    expect(header(/^Pair\b(?!’)/).getAttribute("aria-sort")).toBe("ascending");
    expect(pairRows()).toEqual([
      "AAA↔BBB",
      "AAA↔CCC",
      "AAA↔DDD",
      "BBB↔CCC",
      "BBB↔DDD",
      "CCC↔DDD",
    ]);
    fireEvent.click(within(header(/^Pair\b(?!’)/)).getByRole("button"));
    expect(pairRows()).toEqual([
      "CCC↔DDD",
      "BBB↔DDD",
      "BBB↔CCC",
      "AAA↔DDD",
      "AAA↔CCC",
      "AAA↔BBB",
    ]);

    // Overlap: largest first again, then smallest first; ties read by name.
    fireEvent.click(within(header(/^Overlap/)).getByRole("button"));
    expect(header(/^Overlap/).getAttribute("aria-sort")).toBe("descending");
    expect(pairRows()).toEqual(PAIR_ORDER);
    fireEvent.click(within(header(/^Overlap/)).getByRole("button"));
    expect(pairRows()).toEqual([
      "AAA↔DDD",
      "BBB↔DDD",
      "CCC↔DDD",
      "AAA↔CCC",
      "BBB↔CCC",
      "AAA↔BBB",
    ]);

    // Band: Very high first, then lowest first.
    fireEvent.click(within(header(/^Band/)).getByRole("button"));
    expect(header(/^Band/).getAttribute("aria-sort")).toBe("descending");
    expect(pairRows()).toEqual(PAIR_ORDER);
    fireEvent.click(within(header(/^Band/)).getByRole("button"));
    expect(pairRows()).toEqual([
      "AAA↔DDD",
      "BBB↔DDD",
      "CCC↔DDD",
      "AAA↔CCC",
      "BBB↔CCC",
      "AAA↔BBB",
    ]);

    // Share of your mix: every pair here is 25% + 25% = 50%, so names break the tie.
    fireEvent.click(within(header(/share of your mix/)).getByRole("button"));
    expect(header(/share of your mix/).getAttribute("aria-sort")).toBe("descending");
    expect(pairRows()).toEqual([
      "AAA↔BBB",
      "AAA↔CCC",
      "AAA↔DDD",
      "BBB↔CCC",
      "BBB↔DDD",
      "CCC↔DDD",
    ]);
  });

  it("names the order in the table's caption, and a filter opens in its own order", () => {
    render(<OverlapLens model={MODEL} />);
    fireEvent.click(
      within(screen.getByRole("columnheader", { name: /^Band/ })).getByRole("button"),
    );
    expect(
      screen.getByRole("table", { name: /every pair of your funds, sorted by band/i }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: /^Same-market, lowest first \(3\)$/ }),
    );
    expect(pairRows()).toEqual(["AAA↔CCC", "BBB↔CCC", "AAA↔BBB"]);
    expect(
      screen.getByRole("columnheader", { name: /^Overlap/ }).getAttribute("aria-sort"),
    ).toBe("ascending");
  });

  it("sorts the stacked companies from their headers", () => {
    render(<OverlapLens model={MODEL} />);
    const table = screen.getByRole("table", {
      name: /companies held by the most of your funds/i,
    });
    const names = () =>
      within(table)
        .getAllByRole("row")
        .slice(1)
        .map((tableRow) => within(tableRow).getByRole("rowheader").textContent);
    const press = (name: RegExp) =>
      fireEvent.click(
        within(within(table).getByRole("columnheader", { name })).getByRole("button"),
      );

    expect(names()).toEqual(["Company c1 C1", "Company c2 C2", "Company c4 C4"]);
    press(/^Company/);
    expect(table.querySelector("caption")?.textContent).toMatch(
      /sorted by company name, A to Z/,
    );
    press(/^Company/);
    expect(names()).toEqual(["Company c4 C4", "Company c2 C2", "Company c1 C1"]);
    // Your weight, largest first; c2 and c4 tie at 12.50% and keep id order.
    press(/^Your weight/);
    expect(names()).toEqual(["Company c1 C1", "Company c2 C2", "Company c4 C4"]);
    press(/^Your weight/);
    expect(names()).toEqual(["Company c2 C2", "Company c4 C4", "Company c1 C1"]);
  });

  it("asks for a second fund when the portfolio holds only one", () => {
    const single = {
      ...MODEL,
      split: { ...MODEL.split, fundWeights: { AAA: 1 } },
    } as unknown as WorkspaceModel;
    const html = renderToStaticMarkup(<OverlapLens model={single} />);
    expect(html).toContain("Overlap needs two funds");
    expect(html).not.toContain("All pairs");
  });
});
