import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FundDocument, Holding } from "@/lib/types";
import { decodeComparison } from "@/lib/fragment";
import { write, writeComparison } from "@/lib/fragment-store";
import { CASH_KEY } from "@/lib/types";

import { CompareSurface } from "./CompareSurface";

/**
 * The page's behaviour where a unit test cannot see it: the sentence it prints, the
 * number in that sentence, the tabs that partition it, and the two refusals — an
 * incomplete side and a fund whose coverage withholds its weights.
 *
 * The release hooks are mocked at the module boundary, so everything below them is
 * real: the fragment store, the look-through ledger, `buildOverlap`, `tallyOf`, the
 * market classification and the formatting. The one number this test asserts is the
 * one the library computes, not a number the component invented.
 */

const h = vi.hoisted(() => ({
  /** Mutable so a single test can put a fund below the coverage floor. */
  coverage: { VOO: 100, VTI: 100 } as Record<string, number>,
  holdings: {
    VOO: [
      ["c_0000000001", "Xylem Inc", "XYL", 5000],
      ["c_0000000002", "Chubb Ltd", "CB", 1000],
      ["c_0000000003", "Taiwan Semiconductor", "TSM", 2000],
      ["c_0000000004", "Waste Management", "WM", 2000],
    ],
    VTI: [
      ["c_0000000001", "Xylem Inc", "XYL", 2000],
      ["c_0000000002", "Chubb Ltd", "CB", 4000],
      ["c_0000000003", "Taiwan Semiconductor", "TSM", 2000],
      ["c_0000000005", "Visa Inc", "V", 2000],
    ],
  } as Record<string, Array<[string, string, string | null, number]>>,
}));

const COUNTRIES: Record<string, string> = {
  c_0000000001: "US",
  c_0000000002: "CH",
  c_0000000003: "TW",
  c_0000000004: "US",
  // An offshore holding domicile: the United States, because that is where it trades.
  c_0000000005: "KY",
};

const NAMES: Record<string, string> = {
  VOO: "Vanguard S&P 500 ETF",
  VTI: "Vanguard Total Stock Market ETF",
};

function fundDocument(ticker: string): FundDocument {
  return {
    schema_version: 3,
    ticker,
    fund_id: `f_${ticker.toLowerCase()}`,
    name: NAMES[ticker] ?? `${ticker} Fund`,
    issuer: "Test Issuer",
    as_of: ticker === "VOO" ? "2026-06-30" : "2026-08-31",
    filed_at: "2026-09-04",
    lag_days: 4,
    source: "N-PORT",
    source_url: "https://www.sec.gov/",
    coverage_pct: h.coverage[ticker] ?? 100,
    holdings: (h.holdings[ticker] ?? []).map(
      ([company_id, name, symbol, weight_bp]): Holding => ({
        company_id,
        name,
        ticker: symbol,
        asset_cat: "equity",
        weight_bp,
      }),
    ),
    metrics: { hhi: 0.3, hhi_pct2: 30, effective_n: 3.3, top10_pct: 100 },
    warnings: [],
  };
}

vi.mock("@/lib/use-release", () => ({
  useRelease: () => ({ status: "ready", data: { as_of: "2026-11-02.7" }, error: null }),
  useTickers: () => ({ status: "ready", data: ["VOO", "VTI"], error: null }),
  useFunds: (_release: unknown, tickers: string[]) => ({
    funds: tickers.map((ticker) => fundDocument(ticker)),
    pending: [],
    error: null,
  }),
  useCatalogue: () => ({
    status: "ready",
    data: {
      as_of: "2026-11-02.7",
      funds: {
        VOO: ["Vanguard S&P 500 ETF", "Vanguard", 1, 100],
        VTI: ["Vanguard Total Stock Market ETF", "Vanguard", 1, 100],
      },
    },
    error: null,
  }),
  useCountries: () => ({
    status: "ready",
    data: { companies: COUNTRIES, contested: {} },
    error: null,
  }),
  useCompanySizes: () => ({ status: "idle", data: null, error: null }),
}));

afterEach(cleanup);

beforeEach(() => {
  h.coverage.VOO = 100;
  h.coverage.VTI = 100;
  window.location.hash = "";
  writeComparison([], []);
});

/** Both sides whole and complete: A is all VOO, B is all VTI. */
function twoWholeMixes() {
  writeComparison(
    [{ ticker: "VOO", weight_bp: 10000 }],
    [{ ticker: "VTI", weight_bp: 10000 }],
  );
}

describe("nothing to compare", () => {
  it("opens on two empty mixes and says what a comparison is", () => {
    render(<CompareSurface />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Compare two mixes" }),
    ).toBeTruthy();
    expect(screen.getByRole("region", { name: "Mix A" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Mix B" })).toBeTruthy();
    expect(
      screen.getByRole("heading", { level: 2, name: "Nothing to compare yet" }),
    ).toBeTruthy();
    // No answer, and no table pretending to hold one.
    expect(screen.queryByText(/overlap by/)).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("starting from a portfolio", () => {
  it("fills Mix A with the portfolio's funds, and only its funds", () => {
    // A link from the workspace: 60% VOO, 40% cash. The comparison is funds only, so
    // A arrives holding VOO at 60% and says the side is short — cash is not a fund.
    write({
      mode: "bp",
      entries: [
        { kind: "fund", key: "VOO", amount: 6000 },
        { kind: "cash", key: CASH_KEY, amount: 4000 },
      ],
    });
    render(<CompareSurface />);

    const columnA = screen.getByRole("region", { name: "Mix A" });
    expect(within(columnA).getByText("Total 60.00%")).toBeTruthy();
    expect(
      (
        within(columnA).getByLabelText(
          "Weight of VOO in Mix A, in percent",
        ) as HTMLInputElement
      ).value,
    ).toBe("60.00");
    // Mix B is empty, so this is a portfolio with a comparison beside it, not a
    // comparison — and no number is claimed for it.
    expect(screen.getByText("This is a portfolio, not a comparison.")).toBeTruthy();
    expect(screen.queryByText(/overlap by/)).toBeNull();
  });
});

describe("one side only", () => {
  it("calls a one-sided mix a portfolio and points at the X-Ray", () => {
    writeComparison([{ ticker: "VOO", weight_bp: 10000 }], []);
    render(<CompareSurface />);

    expect(screen.getByText("This is a portfolio, not a comparison.")).toBeTruthy();
    // `next/link` normalises the trailing slash before a hash, so the href is the
    // same form `PortfolioBuilder` renders; the payload is what matters.
    const link = screen.getByRole("link", { name: "Open Mix A in the X-Ray" });
    expect(link.getAttribute("href")).toMatch(/^\/x\/?#v1\./);
    expect(screen.queryByText(/overlap by/)).toBeNull();
  });
});

/** The answer's headline paragraph: "overlap" is a popover button inside it (C-06). */
function headline() {
  return screen.getByText(
    (_, el) =>
      el?.tagName === "P" && /^VOO and VTI overlap by/.test(el.textContent ?? ""),
  );
}

describe("a whole comparison", () => {
  it("states the overlap as one sentence, answer first", () => {
    twoWholeMixes();
    render(<CompareSurface />);

    const sentence = headline();
    // Σ min: XYL 0.20 + CB 0.10 + TSM 0.20 = 50.00% of each mix.
    // Breadth: 1/HHI is 1/0.34 = 2.94 for VOO and 1/0.28 = 3.57 for VTI, 1.21× apart.
    expect(sentence.textContent).toBe(
      "VOO and VTI overlap by 50.00% (high), and VTI is 1.2× broader.",
    );
    // C-07: one dotted line, K shared of U companies · Covered: A, B · Oldest holdings.
    const meta = screen.getByText(/3 shared of 5 companies/);
    expect(meta.textContent).toContain("Covered: VOO 100.00%, VTI 100.00%");
    expect(meta.textContent).toContain("Oldest holdings Jun 30, 2026");
    // ½ Σ |wA − wB| = ½ (0.3 + 0.3 + 0 + 0.2 + 0.2).
    expect(meta.textContent).toContain("Active share 50.00%");
  });

  it("partitions the companies between the three tabs", () => {
    twoWholeMixes();
    render(<CompareSurface />);

    // C-08: each tab carries its own count.
    const shared = screen.getByRole("tab", { name: /^Shared \(\d+\)$/ });
    expect(shared.getAttribute("aria-selected")).toBe("true");

    const sharedRow = screen.getByRole("row", { name: /Xylem Inc/ });
    expect(sharedRow.textContent).toContain("50.00%");
    expect(sharedRow.textContent).toContain("20.00%");
    expect(sharedRow.textContent).toContain("VOO");
    expect(sharedRow.textContent).toContain("VTI");

    fireEvent.click(screen.getByRole("tab", { name: /^Only in A \(\d+\)$/ }));
    expect(screen.getByRole("row", { name: /Waste Management/ }).textContent).toContain(
      "20.00%",
    );
    expect(screen.queryByRole("row", { name: /Visa Inc/ })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /^Only in B \(\d+\)$/ }));
    expect(screen.getByRole("row", { name: /Visa Inc/ }).textContent).toContain("20.00%");
    expect(screen.queryByRole("row", { name: /Waste Management/ })).toBeNull();
  });

  it("is one tab stop, and the arrow keys move between tabs", () => {
    twoWholeMixes();
    render(<CompareSurface />);

    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);

    const shared = screen.getByRole("tab", { name: /^Shared/ });
    fireEvent.keyDown(shared, { key: "ArrowRight" });
    const onlyA = screen.getByRole("tab", { name: /^Only in A/ });
    expect(onlyA.getAttribute("aria-selected")).toBe("true");
    expect(shared.getAttribute("aria-selected")).toBe("false");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(onlyA.id);

    fireEvent.keyDown(onlyA, { key: "End" });
    expect(
      screen.getByRole("tab", { name: /^Only in B/ }).getAttribute("aria-selected"),
    ).toBe("true");
    fireEvent.keyDown(screen.getByRole("tab", { name: /^Only in B/ }), { key: "Home" });
    expect(
      screen.getByRole("tab", { name: /^Shared/ }).getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("puts both market bars on one scale and prints every number again", () => {
    twoWholeMixes();
    render(<CompareSurface />);

    const markets = screen.getByRole("region", { name: "Markets" });
    const bars = within(markets).getAllByRole("img");
    expect(bars).toHaveLength(2);

    // Same 0–100% axis: three segments each, and the text alternative carries the
    // percentages so the colour is never the only meaning.
    for (const bar of bars) {
      expect(bar.querySelectorAll(".bar__seg")).toHaveLength(3);
    }
    expect(bars[0]?.getAttribute("aria-label")).toContain("70.00% United States");
    expect(bars[0]?.getAttribute("aria-label")).toContain("10.00% Developed ex-US");
    expect(bars[0]?.getAttribute("aria-label")).toContain("20.00% Emerging");

    // OD-04: compact labels in the table, the convention named once in the chip. The
    // panel's other table lists countries, where the United States is a row too.
    const tiers = within(markets).getByRole("table", {
      name: /^Market split comparison/,
    });
    const us = within(tiers).getByRole("row", { name: /^US/ });
    expect(us.textContent).toContain("70.00%");
    // Visa's Cayman domicile is the United States, not a fourth bucket: Mix B is
    // 20% Xylem + 20% Visa.
    expect(us.textContent).toContain("40.00%");
    // There is no "not placed" row: what the bar cannot place is stated in the caption.
    expect(within(markets).queryByRole("row", { name: /Not placed/ })).toBeNull();
  });
});

describe("what the page no longer explains itself (C-01, C-02, C-10)", () => {
  it("shares through one button, and links the method instead of printing it", () => {
    twoWholeMixes();
    render(<CompareSurface />);

    expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
    expect(screen.queryByText(/How the overlap is worked out/)).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "How overlap is calculated" })
        .getAttribute("href"),
    ).toMatch(/^\/methodology\/?#overlap$/);
  });
});

describe("refusals", () => {
  it("withholds the number when a side is not whole, and says which side", () => {
    writeComparison(
      [{ ticker: "VOO", weight_bp: 8800 }],
      [{ ticker: "VTI", weight_bp: 10000 }],
    );
    render(<CompareSurface />);

    expect(screen.getByText("Not yet: Mix A has to total 100%.")).toBeTruthy();
    // C-11 / CN_COMPARE_NOT_100.
    expect(
      screen.getByText("Mix A totals 88.00%. Scale to 100% to compare."),
    ).toBeTruthy();
    expect(screen.queryByText(/overlap by/)).toBeNull();
    // Nothing is silently normalised to fill the gap.
    expect(screen.getByText("Total 88.00%")).toBeTruthy();
  });

  it("names the fund when coverage withholds the answer", () => {
    h.coverage.VTI = 52.1;
    twoWholeMixes();
    render(<CompareSurface />);

    // C-12 / CN_COMPARE_WITHHELD: the ticker and the floor, nothing else.
    expect(screen.getByText("Overlap withheld: VTI is under 60% traced.")).toBeTruthy();
    expect(screen.queryByText(/overlap by/)).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("prints the number beside the fund it could only partly trace", () => {
    h.coverage.VTI = 66.4;
    twoWholeMixes();
    render(<CompareSurface />);

    expect(headline().textContent).toContain("50.00%");
    expect(screen.getByText(/Partly traced: VTI in Mix B/)).toBeTruthy();
  });
});

describe("making a side whole", () => {
  it("scales the side to 100% and writes the result into the link", () => {
    writeComparison(
      [
        { ticker: "VOO", weight_bp: 6000 },
        { ticker: "VTI", weight_bp: 2800 },
      ],
      [],
    );
    render(<CompareSurface />);

    const columnA = screen.getByRole("region", { name: "Mix A" });
    expect(within(columnA).getByText("Total 88.00%")).toBeTruthy();

    fireEvent.click(within(columnA).getByRole("button", { name: "Scale to 100%" }));

    expect(within(columnA).getByText("Total 100.00%")).toBeTruthy();
    const vti = within(columnA).getByLabelText(
      "Weight of VTI in Mix A, in percent",
    ) as HTMLInputElement;
    expect(vti.value).toBe("31.82");
    const decoded = decodeComparison(window.location.hash);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.a).toEqual([
        { ticker: "VOO", weight_bp: 6818 },
        { ticker: "VTI", weight_bp: 3182 },
      ]);
    }
  });

  it("splits a side evenly with the library's own split", () => {
    writeComparison(
      [
        { ticker: "VOO", weight_bp: 6000 },
        { ticker: "VTI", weight_bp: 4000 },
      ],
      [],
    );
    render(<CompareSurface />);

    const columnA = screen.getByRole("region", { name: "Mix A" });
    fireEvent.click(within(columnA).getByRole("button", { name: "Split equally" }));

    expect(within(columnA).getByText("Total 100.00%")).toBeTruthy();
    for (const ticker of ["VOO", "VTI"]) {
      const field = within(columnA).getByLabelText(
        `Weight of ${ticker} in Mix A, in percent`,
      ) as HTMLInputElement;
      expect(field.value).toBe("50.00");
    }
  });
});

describe("the mix meter", () => {
  /** The bar's fill, and the sentence beside it, for one side. */
  function meter(label: string) {
    const column = screen.getByRole("region", { name: label });
    const fill = column.querySelector(".meter__fill") as HTMLElement;
    const sentence = column.querySelector(".tally__gate") as HTMLElement;
    return { fill, sentence };
  }

  it("is blue at exactly 100% and red when the side is short", () => {
    writeComparison(
      [{ ticker: "VOO", weight_bp: 10000 }],
      [{ ticker: "VTI", weight_bp: 8800 }],
    );
    render(<CompareSurface />);

    // The same pair the Portfolio page's holdings form uses: `--whole` royal blue at
    // exactly 100%, `--alert` red for anything else. The class is written in full in
    // both states — a concatenated name once rendered `meter__fillmeter__fill--whole`,
    // which matched no rule and left the bar red at 100%.
    expect(meter("Mix A").fill.className).toBe("meter__fill meter__fill--whole");
    expect(meter("Mix B").fill.className).toBe("meter__fill");
    expect(meter("Mix A").sentence.className).toContain("tally__gate--open");
    expect(meter("Mix B").sentence.className).toContain("tally__gate--locked");
  });

  it("is red when the side is over 100%, and the bar does not overflow", () => {
    writeComparison(
      [{ ticker: "VOO", weight_bp: 12000 }],
      [{ ticker: "VTI", weight_bp: 10000 }],
    );
    render(<CompareSurface />);

    const over = meter("Mix A");
    expect(over.fill.className).toBe("meter__fill");
    expect(over.fill.style.width).toBe("100%");
    expect(over.sentence.className).toContain("tally__gate--locked");
    expect(over.sentence.textContent).toBe("20.00% over 100%");
  });
});

describe("sorting the shared table", () => {
  /** The company names in the Shared table, in the order they are drawn. */
  function sharedOrder(): string[] {
    const panel = screen.getByRole("tabpanel");
    return within(panel)
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.querySelector("th")?.textContent?.trim() ?? "");
  }

  it("sorts by In Mix A, In Mix B and In both, and reverses on a second click", () => {
    twoWholeMixes();
    render(<CompareSurface />);

    // Default: the overlap's own term, largest shared weight first. XYL 20%, TSM 20%,
    // CB 10% — the tie broken by company id, so XYL before TSM.
    expect(sharedOrder()).toEqual([
      "Xylem Inc XYL",
      "Taiwan Semiconductor TSM",
      "Chubb Ltd CB",
    ]);

    const header = (name: string) =>
      screen.getByRole("button", { name }) as HTMLButtonElement;
    const sortOf = (name: string) =>
      screen.getByRole("columnheader", { name }).getAttribute("aria-sort");

    expect(sortOf("In both")).toBe("descending");
    expect(sortOf("In Mix A")).toBe("none");

    // In Mix A: XYL 50%, TSM 20%, CB 10%.
    fireEvent.click(header("In Mix A"));
    expect(sortOf("In Mix A")).toBe("descending");
    expect(sortOf("In both")).toBe("none");
    expect(sharedOrder()).toEqual([
      "Xylem Inc XYL",
      "Taiwan Semiconductor TSM",
      "Chubb Ltd CB",
    ]);

    // A second click reverses it: CB 10%, TSM 20%, XYL 50%.
    fireEvent.click(header("In Mix A"));
    expect(sortOf("In Mix A")).toBe("ascending");
    expect(sharedOrder()).toEqual([
      "Chubb Ltd CB",
      "Taiwan Semiconductor TSM",
      "Xylem Inc XYL",
    ]);

    // In Mix B: CB 40%, TSM 20%, XYL 20% — the tie again by company id.
    fireEvent.click(header("In Mix B"));
    expect(sortOf("In Mix B")).toBe("descending");
    expect(sharedOrder()).toEqual([
      "Chubb Ltd CB",
      "Xylem Inc XYL",
      "Taiwan Semiconductor TSM",
    ]);

    // And the caption says which column is in force, so the order is never a mystery.
    expect(screen.getByText(/Sorted by In Mix B, largest first\./)).toBeTruthy();

    // Reversing says so too, in words rather than only in the arrow.
    fireEvent.click(header("In Mix B"));
    expect(sortOf("In Mix B")).toBe("ascending");
    expect(screen.getByText(/Sorted by In Mix B, smallest first\./)).toBeTruthy();
  });
});

describe("the order of a mix", () => {
  it("shows the funds in the order they were added, never re-sorted", () => {
    // The store used to alphabetise both sides on every write, so a side typed
    // VTI then VOO came back VOO then VTI — the same defect the Portfolio page fixed
    // on 2026-11-02, still live on `/compare`. The order is the visitor's.
    writeComparison(
      [
        { ticker: "VTI", weight_bp: 6000 },
        { ticker: "VOO", weight_bp: 4000 },
      ],
      [{ ticker: "VXUS", weight_bp: 10000 }],
    );
    render(<CompareSurface />);
    // Two whole mixes fold into one line; the builders are behind "Edit mixes".
    fireEvent.click(screen.getByRole("button", { name: "Edit mixes" }));

    const labels = (label: string) =>
      (
        within(screen.getByRole("region", { name: label })).getAllByLabelText(
          /^Weight of /,
        ) as HTMLInputElement[]
      ).map((field) => field.getAttribute("aria-label"));

    expect(labels("Mix A")).toEqual([
      "Weight of VTI in Mix A, in percent",
      "Weight of VOO in Mix A, in percent",
    ]);
    expect(labels("Mix B")).toEqual(["Weight of VXUS in Mix B, in percent"]);

    // And the link carries that order, so a reload or a copy shows the same list.
    const decoded = decodeComparison(window.location.hash);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.a.map((entry) => entry.ticker)).toEqual(["VTI", "VOO"]);
    }
  });

  it("carries a portfolio's own order into Mix A, not an alphabetised copy", () => {
    // The other half of the same rule: a portfolio written by the workspace is
    // projected onto the comparison column by `fundsOf`, which used to sort. A
    // portfolio dragged into a deliberate sequence has to arrive in that sequence.
    write({
      mode: "bp",
      entries: [
        { kind: "fund", key: "VTI", amount: 5000 },
        { kind: "fund", key: "VOO", amount: 3000 },
        { kind: "fund", key: "AVUV", amount: 2000 },
      ],
    });
    render(<CompareSurface />);

    const fields = within(
      screen.getByRole("region", { name: "Mix A" }),
    ).getAllByLabelText(/^Weight of /) as HTMLInputElement[];
    expect(fields.map((field) => field.getAttribute("aria-label"))).toEqual([
      "Weight of VTI in Mix A, in percent",
      "Weight of VOO in Mix A, in percent",
      "Weight of AVUV in Mix A, in percent",
    ]);
  });

  it("shows each fund's reporting date beside its name inside Mix A and Mix B", () => {
    h.holdings.VTI = [["c_0000000001", "Co 1", "CO1", 10_000]];
    h.holdings.VOO = [["c_0000000001", "Co 1", "CO1", 10_000]];
    writeComparison(
      [{ ticker: "VTI", weight_bp: 10_000 }],
      [{ ticker: "VOO", weight_bp: 10_000 }],
    );

    render(<CompareSurface />);
    fireEvent.click(screen.getByRole("button", { name: "Edit mixes" }));

    expect(
      within(screen.getByRole("region", { name: "Mix A" })).getByText("Aug 31, 2026"),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Mix B" })).getByText("Jun 30, 2026"),
    ).toBeTruthy();
  });
});
