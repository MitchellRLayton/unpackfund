import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { decodeComparison } from "@/lib/fragment";
import { writeComparison } from "@/lib/fragment-store";
import type { FundDocument, Holding } from "@/lib/types";

import { CompareSurface } from "./CompareSurface";

/**
 * "Paste a list" on `/compare`: the Portfolio page's paste box, once per column.
 *
 * The syntax, the parsing and the preview rules are `lib/paste`'s and are pinned in
 * `lib/paste.test.ts`; what this file proves is the *surface* — that each column reads the
 * same list the Portfolio page reads, that the preview refuses exactly what this page
 * cannot hold (cash, dollars, and a line that is not a fund), that the whole list lands in
 * one write with its share classes intact, and that a mixed paste adds what worked and
 * names what did not.
 *
 * Only the release hooks and the three network calls inside `resolveEntry` are mocked;
 * the fragment store, the parser, the ledger and the overlap arithmetic are real.
 */

type Row = [string, string, string | null, string];

const h = vi.hoisted(() => ({
  tickers: "ready" as "ready" | "loading" | "error",
  catalog: ["VOO", "VTI", "VXUS", "BND"],
  /** What the release's securities shards answer for a symbol, per test. */
  securities: {} as Record<string, Row>,
  /** Share-class aliases the release resolves (`VFIAX` → `VOO`), per test. */
  aliases: {} as Record<string, string>,
  /**
   * A promise the alias lookup waits on, when a test needs the paste suspended
   * mid-resolve. `null` means it answers at once, as it does in every other test here.
   */
  gate: null as Promise<void> | null,
}));

/** Three companies, shared between the funds so the overlap has a figure to print. */
const HOLDINGS: Record<string, Array<[string, string, number]>> = {
  VOO: [
    ["alpha", "Alpha Inc", 6_000],
    ["beta", "Beta Ltd", 4_000],
  ],
  VTI: [
    ["alpha", "Alpha Inc", 4_000],
    ["gamma", "Gamma NV", 6_000],
  ],
};

function feeRow(fee: number) {
  return {
    class_id: null,
    total: fee,
    net: fee,
    waiver: null,
    basis: "stated-net" as const,
    prospectus_date: "2026-04-01",
    filed_at: "2026-04-01",
    form: "497K",
    source_url: "https://www.sec.gov/",
  };
}

/** One fund document, with a whole dollar of holdings so the ledger has something to add. */
function fundDocument(ticker: string): FundDocument {
  return {
    schema_version: 3,
    ticker,
    fund_id: `f_${ticker.toLowerCase()}`,
    name: `${ticker} Fund`,
    issuer: "Test Issuer",
    as_of: "2026-06-30",
    filed_at: "2026-09-04",
    lag_days: 4,
    source: "N-PORT",
    source_url: "https://www.sec.gov/",
    coverage_pct: 100,
    holdings: (HOLDINGS[ticker] ?? [["alpha", "Alpha Inc", 10_000]]).map(
      ([company_id, name, weight_bp]): Holding => ({
        company_id,
        name,
        ticker: null,
        asset_cat: "equity",
        weight_bp,
      }),
    ),
    metrics: { hhi: 0.5, hhi_pct2: 50, effective_n: 2, top10_pct: 100 },
    warnings: [],
    // VOO publishes three classes at three fees; the class a line was pasted as decides
    // which one is read, which is the property the alias test pins.
    fees: {
      classes: {
        VOO: feeRow(0.0003),
        VFIAX: feeRow(0.0004),
        VFINX: feeRow(0.0014),
      },
    },
  };
}

vi.mock("@/lib/use-release", () => ({
  useRelease: () => ({ status: "ready", data: { as_of: "2026-11-02.7" }, error: null }),
  useTickers: () =>
    h.tickers === "ready"
      ? { status: "ready", data: h.catalog, error: null }
      : h.tickers === "loading"
        ? { status: "loading", data: null, error: null }
        : {
            status: "error",
            data: null,
            error: {
              message: "The fund list could not be reached.",
              detail: "",
              kind: "network",
            },
          },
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
        VXUS: ["Vanguard Total International Stock ETF", "Vanguard", 1, 100],
        BND: ["Vanguard Total Bond Market ETF", "Vanguard", 1, 100],
      },
    },
    error: null,
  }),
  useCountries: () => ({
    status: "ready",
    data: { companies: { alpha: "US", beta: "CH", gamma: "TW" }, contested: {} },
    error: null,
  }),
  useCompanySizes: () => ({ status: "idle", data: null, error: null }),
}));

vi.mock("@/lib/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/data")>()),
  // The three calls `resolveEntry` makes: the alias map, the securities shard, and the
  // "does this release publish stocks at all" flag. Everything else stays real.
  resolveAlias: async (_release: unknown, ticker: string) => {
    if (h.gate) await h.gate;
    return h.aliases[ticker] ?? null;
  },
  loadSecurities: async () => new Map(Object.entries(h.securities)),
  publishesSecurities: () => true,
}));

afterEach(cleanup);

beforeEach(() => {
  window.location.hash = "";
  writeComparison([], []);
  h.tickers = "ready";
  h.catalog = ["VOO", "VTI", "VXUS", "BND"];
  h.securities = {};
  h.aliases = {};
  h.gate = null;
});

/** The column for one side, so every query names the side it is about. */
function column(side: "Mix A" | "Mix B") {
  return within(screen.getByRole("region", { name: side }));
}

const textareaFor = (side: "Mix A" | "Mix B") =>
  column(side).getByLabelText(`Funds to paste into ${side}, one per line`);

/** Type a list into one column and press its own Add button. */
function typePaste(side: "Mix A" | "Mix B", text: string) {
  fireEvent.change(textareaFor(side), { target: { value: text } });
  const add = column(side).getByRole("button", { name: /^Add \d+ funds?$/ });
  fireEvent.click(add);
  return add;
}

const read = () => {
  const decoded = decodeComparison(window.location.hash);
  return decoded.ok ? { a: decoded.a, b: decoded.b } : null;
};

describe("pasting a list into a mix", () => {
  it("writes both sides in pasted order, clears the boxes and compares them", async () => {
    render(<CompareSurface />);

    typePaste("Mix A", "VOO 60%\nVTI 40%");
    await screen.findByText("Added 2 funds");
    // The box is a one-shot: what it read is now on the page, not in the field.
    expect((textareaFor("Mix A") as HTMLTextAreaElement).value).toBe("");

    typePaste("Mix B", "VTI 100%");
    await screen.findByText("Added 1 fund");
    expect((textareaFor("Mix B") as HTMLTextAreaElement).value).toBe("");

    expect(read()).toEqual({
      a: [
        { ticker: "VOO", weight_bp: 6_000 },
        { ticker: "VTI", weight_bp: 4_000 },
      ],
      b: [{ ticker: "VTI", weight_bp: 10_000 }],
    });

    // Both sides whole: the overlap is calculated and printed.
    await screen.findByText(/Inspect company-by-company holdings/);
    expect(document.getElementById("compare-differences-title")).toBeTruthy();
  });

  it("reads bullets, numbering, tabs and bare numbers the way the Portfolio page does", async () => {
    render(<CompareSurface />);

    fireEvent.change(textareaFor("Mix A"), {
      target: { value: "1. VOO 60\n- VTI:\t40" },
    });
    const preview = column("Mix A").getByRole("list", {
      name: "What the paste will add to Mix A",
    });
    expect(within(preview).getByText("60.00%")).toBeTruthy();
    expect(within(preview).getByText("40.00%")).toBeTruthy();

    fireEvent.click(column("Mix A").getByRole("button", { name: "Add 2 funds" }));
    await screen.findByText("Added 2 funds");
    expect(read()?.a).toEqual([
      { ticker: "VOO", weight_bp: 6_000 },
      { ticker: "VTI", weight_bp: 4_000 },
    ]);
  });

  it("adds a bare ticker at no weight, exactly as its preview line says", async () => {
    render(<CompareSurface />);

    fireEvent.change(textareaFor("Mix A"), { target: { value: "BND" } });
    const preview = column("Mix A").getByRole("list", {
      name: "What the paste will add to Mix A",
    });
    // The preview promises "no weight yet", so the write must not invent one.
    expect(within(preview).getByText("no weight yet")).toBeTruthy();

    fireEvent.click(column("Mix A").getByRole("button", { name: "Add 1 fund" }));
    await screen.findByText("Added 1 fund");
    expect(read()?.a).toEqual([{ ticker: "BND", weight_bp: 0 }]);
  });

  it("keeps the share class a line was pasted as, and reads that class's fee", async () => {
    h.aliases = { VFIAX: "VOO" };
    render(<CompareSurface />);

    typePaste("Mix A", "VFIAX 100%");
    await screen.findByText("Added 1 fund");
    expect(read()?.a).toEqual([{ ticker: "VOO", weight_bp: 10_000, cls: "VFIAX" }]);
    // The link carries it, so the X-Ray reads the same class this column did.
    expect(window.location.hash.startsWith("#v4.")).toBe(true);
    expect(column("Mix A").getByText("Entered as VFIAX")).toBeTruthy();

    typePaste("Mix B", "VOO 100%");
    await screen.findByText("Added 1 fund");
    // 0.04% (VFIAX) against 0.03% (VOO): the class survives the paste, so the fee is the
    // class's and not the published fund's.
    await screen.findByText("0.04% vs 0.03%");
  });
});

describe("what the preview refuses on /compare", () => {
  it("refuses a dollar line without naming a toggle this page does not have", () => {
    render(<CompareSurface />);
    fireEvent.change(textareaFor("Mix A"), { target: { value: "VOO $10,000" } });

    const preview = column("Mix A").getByRole("list", {
      name: "What the paste will add to Mix A",
    });
    const line = within(preview).getByText(/percentages only/);
    expect(line.textContent).toContain("$10,000.00");
    // The Portfolio's sentence points at the Dollars toggle; this page has none.
    expect(line.textContent).not.toMatch(/toggle|dollar mode/);

    const add = column("Mix A").getByRole("button", { name: "Add 0 funds" });
    expect((add as HTMLButtonElement).disabled).toBe(true);
  });

  it("refuses cash, because a comparison is between funds", () => {
    render(<CompareSurface />);
    fireEvent.change(textareaFor("Mix A"), { target: { value: "cash 20%" } });

    expect(
      column("Mix A").getByText(
        "Cash cannot be compared: a comparison is between funds.",
      ),
    ).toBeTruthy();
    expect(
      (column("Mix A").getByRole("button", { name: "Add 0 funds" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("refuses a malformed ticker, a percentage above 100, and unreadable text", () => {
    render(<CompareSurface />);
    fireEvent.change(textareaFor("Mix A"), {
      target: { value: "VOO!! 50%\nVTI 140%\nVXUS fifty" },
    });

    const preview = column("Mix A").getByRole("list", {
      name: "What the paste will add to Mix A",
    });
    expect(within(preview).getByText(/not a ticker/)).toBeTruthy();
    expect(within(preview).getByText(/more than 100%/)).toBeTruthy();
    expect(within(preview).getByText(/Could not read “fifty”/)).toBeTruthy();
    expect(column("Mix A").getByText("3 cannot be added")).toBeTruthy();
  });

  it("marks the second of two identical lines rather than adding it twice", () => {
    render(<CompareSurface />);
    fireEvent.change(textareaFor("Mix A"), { target: { value: "VOO 50%\nVOO 50%" } });

    const preview = column("Mix A").getByRole("list", {
      name: "What the paste will add to Mix A",
    });
    expect(
      within(preview).getByText(/Listed twice: this line repeats line 1\./),
    ).toBeTruthy();
    expect(column("Mix A").getByRole("button", { name: "Add 1 fund" })).toBeTruthy();
  });
});

describe("what the release refuses on submit", () => {
  it("adds the funds that resolved and names the line that did not", async () => {
    h.securities = { AAPL: ["c_aapl", "APPLE INC", "NASDAQ", "ok"] };
    render(<CompareSurface />);

    typePaste("Mix A", "AAPL 20%\nVOO 80%");
    await screen.findByText("Added 1 fund");

    expect(read()?.a).toEqual([{ ticker: "VOO", weight_bp: 8_000 }]);
    expect(screen.getByText("AAPL: AAPL is a stock, not a fund")).toBeTruthy();
    // A partial add is a refusal as well as a success, so it is announced as one.
    expect(
      screen.getByText("Added 1 fund").closest(".notice")?.getAttribute("role"),
    ).toBe("alert");
  });

  it("refuses a ticker this release does not publish", async () => {
    render(<CompareSurface />);

    typePaste("Mix A", "ZZZZ 20%");
    await screen.findByText("Nothing from the paste could be added");

    expect(screen.getByText("ZZZZ: ZZZZ is not in release 2026-11-02.7")).toBeTruthy();
    // Nothing was written — the link is still empty — and the text is there to correct.
    expect(window.location.hash).toBe("");
    expect((textareaFor("Mix A") as HTMLTextAreaElement).value).toBe("ZZZZ 20%");
  });

  it("refuses a fund already on that side, without overwriting its weight", async () => {
    render(<CompareSurface />);

    typePaste("Mix A", "VOO 100%");
    await screen.findByText("Added 1 fund");

    typePaste("Mix A", "VOO 50%");
    await screen.findByText("Nothing from the paste could be added");
    expect(screen.getByText("VOO: VOO is already in Mix A")).toBeTruthy();
    expect(read()?.a).toEqual([{ ticker: "VOO", weight_bp: 10_000 }]);
  });

  it("refuses a share class of a fund already on that side", async () => {
    h.aliases = { VFIAX: "VOO" };
    render(<CompareSurface />);

    typePaste("Mix A", "VOO 100%");
    await screen.findByText("Added 1 fund");

    typePaste("Mix A", "VFIAX 50%");
    await screen.findByText("Nothing from the paste could be added");
    expect(
      screen.getByText("VFIAX: VFIAX is a share class of VOO, which is already in Mix A"),
    ).toBeTruthy();
    expect(read()?.a).toEqual([{ ticker: "VOO", weight_bp: 10_000 }]);
  });

  it("clears the refusal as soon as the visitor edits the box", async () => {
    render(<CompareSurface />);

    typePaste("Mix A", "ZZZZ 20%");
    await screen.findByText("Nothing from the paste could be added");

    fireEvent.change(textareaFor("Mix A"), { target: { value: "ZZZY 20%" } });
    expect(screen.queryByText("Nothing from the paste could be added")).toBeNull();
  });
});

describe("the guards around a paste", () => {
  it("waits for the ticker list instead of refusing a good ticker", async () => {
    h.tickers = "loading";
    render(<CompareSurface />);

    typePaste("Mix A", "VOO 100%");
    await screen.findByText("Still reading the fund list");

    // No false "not in release", and nothing written against an empty catalogue.
    expect(screen.queryByText(/is not in release/)).toBeNull();
    expect(window.location.hash).toBe("");
  });

  it("says the fund list could not be read rather than blaming the tickers", async () => {
    h.tickers = "error";
    render(<CompareSurface />);

    typePaste("Mix A", "VOO 100%");
    await screen.findByText("The fund list could not be read");
    expect(screen.getByText("The fund list could not be reached.")).toBeTruthy();
    expect(window.location.hash).toBe("");
  });

  it("stops at the 40-fund cap and says so", async () => {
    // 39 funds already on the side: the first line fits, the second is over the cap.
    const full = Array.from({ length: 39 }, (_, index) => ({
      ticker: `Q${String(index).padStart(2, "0")}`,
      weight_bp: 100,
    }));
    writeComparison(full, []);
    render(<CompareSurface />);

    typePaste("Mix A", "VOO 50%\nVTI 50%");
    await screen.findByText("Added 1 fund");

    expect(screen.getByText("Mix A holds at most 40 funds.")).toBeTruthy();
    const a = read()?.a ?? [];
    expect(a).toHaveLength(40);
    expect(a[39]).toEqual({ ticker: "VOO", weight_bp: 5_000 });
  });

  it("reports the rows the store wrote, not the rows it resolved", async () => {
    // The only way to make those two numbers differ is to change the side while a paste is
    // suspended inside `resolveEntry`. The alias lookup is that suspension point, so the
    // test holds it open, fills Mix A to 40 funds, and lets the paste finish: every line
    // resolved, `append` wrote none, and the notice must say so and leave the text alone.
    h.aliases = { VFIAX: "VOO" };
    let open = () => {};
    h.gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    render(<CompareSurface />);

    fireEvent.change(textareaFor("Mix A"), { target: { value: "VFIAX 100%" } });
    fireEvent.click(column("Mix A").getByRole("button", { name: "Add 1 fund" }));
    // Mix A fills up underneath the paste, between resolution and the write.
    act(() =>
      writeComparison(
        Array.from({ length: 40 }, (_, index) => ({
          ticker: `Q${String(index).padStart(2, "0")}`,
          weight_bp: 250,
        })),
        [],
      ),
    );
    act(() => open());

    await screen.findByText("Nothing from the paste could be added");
    expect(
      screen.getByText(/this side changed while the paste was resolving/),
    ).toBeTruthy();
    // Nothing was written, so the list is still in the box for a second attempt.
    expect((textareaFor("Mix A") as HTMLTextAreaElement).value).toBe("VFIAX 100%");
    expect(read()?.a).toHaveLength(40);
    expect(read()?.a?.some((entry) => entry.ticker === "VOO")).toBe(false);
  });

  it("disables the box on a full side, and the add field says why once", () => {
    const full = Array.from({ length: 40 }, (_, index) => ({
      ticker: `Q${String(index).padStart(2, "0")}`,
      weight_bp: 250,
    }));
    writeComparison(full, []);
    render(<CompareSurface />);

    expect((textareaFor("Mix A") as HTMLTextAreaElement).disabled).toBe(true);
    expect(
      (column("Mix A").getByRole("button", { name: "Add 0 funds" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    // One explanation, not two: the add field above already says why both controls are off.
    expect(
      column("Mix A").getAllByText(
        "A mix holds up to 40 funds. Remove one to add another.",
      ),
    ).toHaveLength(1);
  });
});

describe("two paste boxes on one page", () => {
  it("are told apart by name, and neither reuses the other's ids", () => {
    render(<CompareSurface />);

    const a = textareaFor("Mix A");
    const b = textareaFor("Mix B");
    expect(a).not.toBe(b);

    // The id that has to be per-instance is the one `aria-describedby` points at: a
    // hardcoded one would describe the second column's box with the first column's hint.
    const hintA = document.getElementById(a.getAttribute("aria-describedby") ?? "");
    const hintB = document.getElementById(b.getAttribute("aria-describedby") ?? "");
    expect(hintA).toBeTruthy();
    expect(hintB).toBeTruthy();
    expect(hintA?.id).not.toBe(hintB?.id);
    expect(hintA?.textContent).toContain("A bare number is a percent");

    fireEvent.change(a, { target: { value: "VOO 50%" } });
    fireEvent.change(b, { target: { value: "VTI 50%" } });

    // Each preview names its own column, and each reads only its own box.
    const previewA = column("Mix A").getByRole("list", {
      name: "What the paste will add to Mix A",
    });
    const previewB = column("Mix B").getByRole("list", {
      name: "What the paste will add to Mix B",
    });
    expect(within(previewA).getByText("VOO")).toBeTruthy();
    expect(within(previewA).queryByText("VTI")).toBeNull();
    expect(within(previewB).getByText("VTI")).toBeTruthy();
    expect(within(previewB).queryByText("VOO")).toBeNull();

    // The disclosure names its own column too — the add field already says
    // "Add a fund to Mix A", and a screen reader's control list shows both boxes.
    const nameOf = (side: "Mix A" | "Mix B") =>
      column(side)
        .getByText(/^Paste a list/)
        .textContent?.replace(/\s+/g, " ")
        .trim();
    expect(nameOf("Mix A")).toBe("Paste a list into Mix A");
    expect(nameOf("Mix B")).toBe("Paste a list into Mix B");

    // Two disclosures mounted together must not share a DOM id.
    const ids = [...document.querySelectorAll("[id]")].map((node) => node.id);
    expect(ids).toHaveLength(new Set(ids).size);
  });

  it("writes each side atomically, so one list never lands on the other", async () => {
    render(<CompareSurface />);

    typePaste("Mix A", "VOO 60%\nVTI 40%");
    typePaste("Mix B", "VXUS 70%\nBND 30%");
    // Both sides announce their own list: two boxes, two notices.
    await waitFor(() => expect(screen.getAllByText("Added 2 funds")).toHaveLength(2));

    await waitFor(() =>
      expect(read()).toEqual({
        a: [
          { ticker: "VOO", weight_bp: 6_000 },
          { ticker: "VTI", weight_bp: 4_000 },
        ],
        b: [
          { ticker: "VXUS", weight_bp: 7_000 },
          { ticker: "BND", weight_bp: 3_000 },
        ],
      }),
    );
  });
});
