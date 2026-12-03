import { describe, expect, it } from "vitest";

import {
  MAX_FRAGMENT_CHARS,
  decodeComparison,
  decodePortfolio,
  encodeComparison,
  encodePortfolio,
  equalWeights,
  fundWeights,
  isComplete,
  shareUrl,
} from "./fragment";
import type { Portfolio, PortfolioEntry } from "./types";

const fiveFunds: PortfolioEntry[] = [
  { kind: "fund", key: "QQQ", amount: 2000 },
  { kind: "fund", key: "AVUV", amount: 2000 },
  { kind: "fund", key: "VOO", amount: 2000 },
  { kind: "fund", key: "SPY", amount: 2000 },
  { kind: "fund", key: "ARKK", amount: 2000 },
];

const portfolio = (
  entries: PortfolioEntry[],
  mode: Portfolio["mode"] = "bp",
): Portfolio => ({ mode, entries });

function encodeBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

describe("v3 encode/decode", () => {
  it("round-trips a five-fund portfolio exactly, in the order given", () => {
    const decoded = decodePortfolio(`#${encodePortfolio(portfolio(fiveFunds))}`);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.portfolio.mode).toBe("bp");
    // QQQ, AVUV, VOO, SPY, ARKK — not alphabetical. The builder shows the order the
    // visitor typed, and the link must reproduce it rather than re-sorting it.
    expect(decoded.portfolio.entries).toEqual(fiveFunds);
    expect(decoded.complete).toBe(true);
  });

  it("treats the order as part of the portfolio, not as noise to normalise", () => {
    const forward = encodePortfolio(portfolio(fiveFunds));
    const backward = encodePortfolio(portfolio([...fiveFunds].reverse()));
    expect(forward).not.toBe(backward);

    const decoded = decodePortfolio(backward);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.portfolio.entries.map((entry) => entry.key)).toEqual([
      "ARKK",
      "SPY",
      "VOO",
      "AVUV",
      "QQQ",
    ]);
  });

  it("keeps a dragged order that is neither alphabetical nor kind-sorted", () => {
    // A stock between two funds: the old sort put every fund before every security.
    const dragged: PortfolioEntry[] = [
      { kind: "fund", key: "VTI", amount: 1000 },
      { kind: "security", key: "AMZN", amount: 2000 },
      { kind: "fund", key: "AVUV", amount: 3000 },
      { kind: "cash", key: "CASH", amount: 4000 },
    ];
    const decoded = decodePortfolio(encodePortfolio(portfolio(dragged)));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.portfolio.entries).toEqual(dragged);
  });

  it("keeps the mode, because a $ link is not a % link", () => {
    const dollars = portfolio(
      [
        { kind: "fund", key: "VT", amount: 900_000 },
        { kind: "security", key: "AMZN", amount: 100_000 },
      ],
      "usd",
    );
    const decoded = decodePortfolio(encodePortfolio(dollars));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.portfolio.mode).toBe("usd");
    expect(decoded.portfolio.entries).toEqual([
      { kind: "fund", key: "VT", amount: 900_000 },
      { kind: "security", key: "AMZN", amount: 100_000 },
    ]);
    // Dollars are their own total: 90/10 needs no 100% rule.
    expect(decoded.complete).toBe(true);
  });

  it("stays far inside the length cap for a large portfolio", () => {
    const many: PortfolioEntry[] = Array.from({ length: 40 }, (_, index) => ({
      kind: "fund",
      key: `FUND${index}`,
      amount: 250,
    }));
    const encoded = encodePortfolio(portfolio(many));
    expect(encoded.length).toBeLessThan(MAX_FRAGMENT_CHARS);
    expect(decodePortfolio(encoded).ok).toBe(true);
  });

  it("accepts a bare fragment as well as a hash", () => {
    const encoded = encodePortfolio(portfolio(fiveFunds));
    expect(decodePortfolio(encoded).ok).toBe(true);
    expect(decodePortfolio(`#${encoded}`).ok).toBe(true);
  });

  it("decodes a golden URL, so the format cannot drift unnoticed", () => {
    // Regenerated 2026-11-02 when the order became part of the portfolio: the old
    // golden was the same five funds alphabetised, which is exactly the behaviour the
    // builder no longer has. Decoding either one still works; only the writer changed.
    expect(encodePortfolio(portfolio(fiveFunds))).toBe(
      "v3.WyJicCIsW1siZiIsIlFRUSIsMjAwMF0sWyJmIiwiQVZVViIsMjAwMF0sWyJmIiwiVk9PIiwyMDAwXSxbImYiLCJTUFkiLDIwMDBdLFsiZiIsIkFSS0siLDIwMDBdXV0",
    );
    // The old golden, unchanged, still opens as the alphabetical list it always was.
    const legacyGolden = decodePortfolio(
      "#v3.WyJicCIsW1siZiIsIkFSS0siLDIwMDBdLFsiZiIsIkFWVVYiLDIwMDBdLFsiZiIsIlFRUSIsMjAwMF0sWyJmIiwiU1BZIiwyMDAwXSxbImYiLCJWT08iLDIwMDBdXV0",
    );
    expect(legacyGolden.ok).toBe(true);
    if (!legacyGolden.ok) return;
    expect(legacyGolden.portfolio.entries.map((entry) => entry.key)).toEqual([
      "ARKK",
      "AVUV",
      "QQQ",
      "SPY",
      "VOO",
    ]);
  });

  it("carries a stock and cash in the same list as a fund", () => {
    const mixed = portfolio([
      { kind: "fund", key: "VT", amount: 9000 },
      { kind: "security", key: "AMZN", amount: 900 },
      { kind: "cash", key: "CASH", amount: 100 },
    ]);
    expect(encodePortfolio(mixed)).toBe(
      "v3.WyJicCIsW1siZiIsIlZUIiw5MDAwXSxbInMiLCJBTVpOIiw5MDBdLFsiYyIsIkNBU0giLDEwMF1dXQ",
    );
    const decoded = decodePortfolio(encodePortfolio(mixed));
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    // The order the visitor has, not a kind order: fund, then the stock, then cash.
    expect(decoded.portfolio.entries.map((entry) => entry.kind)).toEqual([
      "fund",
      "security",
      "cash",
    ]);
  });
});

describe("refusals", () => {
  const reject = (hash: string) => {
    const decoded = decodePortfolio(hash);
    expect(decoded.ok).toBe(false);
    return decoded.ok ? null : decoded.reason;
  };

  it("refuses a version it does not know rather than guessing", () => {
    expect(reject(`#v9.${encodeBase64Url("[]")}`)).toBe("unknown-version");
  });

  it("refuses a damaged payload", () => {
    expect(reject("#v3.!!!!")).toBe("malformed");
    // Valid base64, invalid JSON.
    expect(reject(`#v3.${encodeBase64Url("not json")}`)).toBe("malformed");
    // Valid JSON, not the v3 shape.
    expect(reject(`#v3.${encodeBase64Url('{"a":1}')}`)).toBe("malformed");
  });

  it("keeps an over-100 total, and calls it incomplete rather than rewriting it", () => {
    const over = portfolio([
      { kind: "fund", key: "VOO", amount: 6000 },
      { kind: "fund", key: "QQQ", amount: 6000 },
    ]);
    // 120% is what the builder holds while a row is being lowered: the link has to
    // come back as it was written or a reload would discard the numbers on screen.
    // It is not *complete*, so the ledger says the percentages do not add up and
    // computes nothing from them.
    const decoded = decodePortfolio(`#${encodePortfolio(over)}`);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.portfolio.entries.map((entry) => entry.amount)).toEqual([6000, 6000]);
    expect(decoded.complete).toBe(false);
    // Renormalising 120% back to 100% would answer a question nobody asked.
    expect(decoded.portfolio.entries).toEqual(over.entries);
  });

  it("refuses two cash entries, because cash is one line", () => {
    const twoCash = portfolio([
      { kind: "cash", key: "CASH", amount: 1000 },
      { kind: "cash", key: "CASH", amount: 2000 },
    ]);
    expect(reject(`#${encodePortfolio(twoCash)}`)).toBe("invalid-entry");
  });

  it("refuses a holding repeated in the list", () => {
    const duplicated = portfolio([
      { kind: "fund", key: "VOO", amount: 4000 },
      { kind: "fund", key: "VOO", amount: 6000 },
    ]);
    expect(reject(`#${encodePortfolio(duplicated)}`)).toBe("invalid-entry");
  });

  it("refuses a symbol the fragment format cannot carry", () => {
    const lower = portfolio([{ kind: "security", key: "amzn", amount: 10_000 }]);
    const tooLong = portfolio([{ kind: "security", key: "TOOLONGSYM1", amount: 10_000 }]);
    expect(reject(`#${encodePortfolio(lower)}`)).toBe("invalid-entry");
    expect(reject(`#${encodePortfolio(tooLong)}`)).toBe("invalid-entry");
  });

  it("refuses a fund entry keyed CASH", () => {
    // Cash is a kind, not a ticker: an entry that claims both would make the ledger
    // count it twice — once as a company-less position and once as a security.
    const sneaky = portfolio([{ kind: "fund", key: "CASH", amount: 10_000 }]);
    expect(reject(`#${encodePortfolio(sneaky)}`)).toBe("invalid-entry");
  });

  it("refuses an amount that is not a non-negative integer", () => {
    for (const amount of [-1, 12.5, 10_001]) {
      const bad = portfolio([{ kind: "fund", key: "VOO", amount }]);
      expect(reject(`#${encodePortfolio(bad)}`)).toBe("invalid-entry");
    }
  });

  it("refuses a link longer than any portfolio should be", () => {
    expect(reject(`#v3.${"A".repeat(MAX_FRAGMENT_CHARS)}`)).toBe("too-long");
  });

  it("reports an empty fragment as empty, not as an error", () => {
    expect(reject("#")).toBe("empty");
  });
});

describe("legacy versions still read", () => {
  it("decodes a v1 funds-only link", () => {
    const decoded = decodePortfolio(
      "#v1.W1siQVJLSyIsMjAwMF0sWyJBVlVWIiwyMDAwXSxbIlFRUSIsMjAwMF0sWyJTUFkiLDIwMDBdLFsiVk9PIiwyMDAwXV0",
    );
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.portfolio.mode).toBe("bp");
    expect(decoded.portfolio.entries.map((entry) => entry.key)).toEqual([
      "ARKK",
      "AVUV",
      "QQQ",
      "SPY",
      "VOO",
    ]);
    expect(decoded.portfolio.entries.every((entry) => entry.kind === "fund")).toBe(true);
    expect(decoded.complete).toBe(true);
  });

  it("decodes a v2 comparison into two fund lists", () => {
    const payload = encodeBase64Url(
      JSON.stringify({
        a: [["VOO", 6000]],
        b: [["QQQ", 4000]],
      }),
    );
    const decoded = decodeComparison(`#v2.${payload}`);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.a).toEqual([{ ticker: "VOO", weight_bp: 6000 }]);
    expect(decoded.b).toEqual([{ ticker: "QQQ", weight_bp: 4000 }]);
    expect(decoded.completeA).toBe(false);
    // A v2 link is a fund portfolio at basis points with the same entries as side A.
    expect(decoded.portfolio.entries).toEqual([
      { kind: "fund", key: "VOO", amount: 6000 },
    ]);
  });

  it("projects a v3 portfolio onto the fund-only comparison view", () => {
    const mixed = portfolio(
      [
        { kind: "fund", key: "VT", amount: 900_000 },
        { kind: "security", key: "AMZN", amount: 100_000 },
      ],
      "usd",
    );
    expect(fundWeights(mixed)).toEqual([{ ticker: "VT", weight_bp: 9000 }]);
  });
});

describe("weights and completeness", () => {
  it("needs exactly 100% in percent mode", () => {
    expect(isComplete("bp", [])).toBe(false);
    expect(isComplete("bp", [{ kind: "fund", key: "VOO", amount: 9999 }])).toBe(false);
    expect(isComplete("bp", [{ kind: "fund", key: "VOO", amount: 10_000 }])).toBe(true);
  });

  it("treats any non-zero total as complete in dollar mode", () => {
    expect(isComplete("usd", [])).toBe(false);
    expect(isComplete("usd", [{ kind: "cash", key: "CASH", amount: 0 }])).toBe(false);
    expect(isComplete("usd", [{ kind: "fund", key: "VOO", amount: 1 }])).toBe(true);
  });

  it("splits equally into integers that total exactly 100%", () => {
    const entries = equalWeights(["AAA", "BBB", "CCC"]);
    expect(entries.map((entry) => entry.amount)).toEqual([3334, 3333, 3333]);
    expect(entries.every((entry) => entry.kind === "fund")).toBe(true);
  });

  it("builds a share URL from path and fragment only", () => {
    const url = shareUrl("https://unpackfund.com/#stale", portfolio(fiveFunds));
    expect(url.startsWith("https://unpackfund.com/#v3.")).toBe(true);
    expect(url).not.toContain("stale");
  });
});

describe("a comparison keeps the order it was given", () => {
  // The comparison writer used to alphabetise both sides, so `/compare` re-ordered the
  // funds the moment it wrote the link: a list typed VTI, VXUS, BND came back BND, VTI,
  // VXUS on the next render. The order is the visitor's on both pages (see the module
  // header), so the writer must not normalise it — this is the regression test for that.
  const typedA = [
    { ticker: "VTI", weight_bp: 6000 },
    { ticker: "VXUS", weight_bp: 3000 },
    { ticker: "BND", weight_bp: 1000 },
  ];
  const typedB = [
    { ticker: "AVGV", weight_bp: 5000 },
    { ticker: "AVUV", weight_bp: 5000 },
  ];

  it("writes the sides in the order they were typed, not alphabetically", () => {
    const decoded = decodeComparison(`#${encodeComparison(typedA, typedB)}`);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.a.map((entry) => entry.ticker)).toEqual(["VTI", "VXUS", "BND"]);
    expect(decoded.b.map((entry) => entry.ticker)).toEqual(["AVGV", "AVUV"]);
  });

  it("round-trips a one-sided comparison in order too", () => {
    const decoded = decodeComparison(`#${encodeComparison(typedA, [])}`);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.a.map((entry) => entry.ticker)).toEqual(["VTI", "VXUS", "BND"]);
  });

  it("keeps the order of a second side that was filled first", () => {
    // `/compare` lets a visitor fill B before A, and that link is a real comparison.
    const decoded = decodeComparison(`#${encodeComparison([], typedB)}`);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.a).toEqual([]);
    expect(decoded.b.map((entry) => entry.ticker)).toEqual(["AVGV", "AVUV"]);
  });
});

describe("a comparison with only a second side", () => {
  // `/compare` starts empty and lets a visitor fill either column first. A link that
  // carries only B is a real comparison, not an empty view: it has to decode, and it
  // has to keep B, or a reload silently drops the half the visitor just typed.
  const onlyB = encodeComparison([], [{ ticker: "VTI", weight_bp: 10000 }]);

  it("encodes as a comparison rather than as an empty fragment", () => {
    expect(onlyB.startsWith("v2.")).toBe(true);
  });

  it("decodes with an empty A and a full B", () => {
    const decoded = decodeComparison(`#${onlyB}`);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.a).toEqual([]);
    expect(decoded.b).toEqual([{ ticker: "VTI", weight_bp: 10000 }]);
    expect(decoded.portfolio.entries).toEqual([]);
    expect(decoded.completeA).toBe(false);
    expect(decoded.completeB).toBe(true);
  });

  it("still refuses a link with nothing on either side", () => {
    const payload = Buffer.from(JSON.stringify({ a: [], b: [] }), "utf8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const empty = `#v2.${payload}`;
    expect(decodeComparison(empty)).toEqual({ ok: false, reason: "empty" });
  });
});

describe("v4: the share class the visitor typed (T-0052 phase 3)", () => {
  const typed: PortfolioEntry[] = [
    { kind: "fund", key: "VOO", amount: 4000, cls: "VFIAX" },
    { kind: "fund", key: "VTI", amount: 3000 },
    { kind: "security", key: "AAPL", amount: 1000 },
    { kind: "fund", key: "BND", amount: 2000, cls: "VBTLX" },
  ];

  it("round-trips a class on some entries and none on others, in order", () => {
    const hash = encodePortfolio(portfolio(typed));
    expect(hash.startsWith("v4.")).toBe(true);
    const decoded = decodePortfolio(`#${hash}`);
    expect(decoded.ok && decoded.portfolio.entries).toEqual(typed);
    expect(decoded.ok && decoded.complete).toBe(true);
  });

  it("writes v3, byte for byte, when no entry has a class", () => {
    // The golden link of the v3 tests: a class-less portfolio is not touched by phase 3.
    const hash = encodePortfolio(portfolio(fiveFunds));
    expect(hash.startsWith("v3.")).toBe(true);
    expect(JSON.parse(atob(hash.slice(3).replace(/-/g, "+").replace(/_/g, "/")))).toEqual(
      ["bp", fiveFunds.map((entry) => ["f", entry.key, entry.amount])],
    );
  });

  it("still opens an old link that stored the published ticker, with no class", () => {
    const old = encodePortfolio(portfolio([{ kind: "fund", key: "VOO", amount: 10000 }]));
    const decoded = decodePortfolio(`#${old}`);
    expect(decoded.ok && decoded.portfolio.entries).toEqual([
      { kind: "fund", key: "VOO", amount: 10000 },
    ]);
  });

  it("is refused by the v3 reader's rule: a fourth element under v3 is malformed", () => {
    const payload = encodeBase64Url(
      JSON.stringify(["bp", [["f", "VOO", 10000, "VFIAX"]]]),
    );
    expect(decodePortfolio(`#v3.${payload}`)).toEqual({
      ok: false,
      reason: "invalid-entry",
    });
    expect(decodePortfolio(`#v4.${payload}`).ok).toBe(true);
  });

  it.each([
    ["a stock", ["s", "AAPL", 1000, "AAPL.X"]],
    ["cash", ["c", "CASH", 1000, "XYZ"]],
    ["the fund's own key", ["f", "VOO", 1000, "VOO"]],
    ["a non-string", ["f", "VOO", 1000, 7]],
    ["a symbol the format cannot carry", ["f", "VOO", 1000, "vfiax!"]],
    ["a five-element entry", ["f", "VOO", 1000, "VFIAX", "x"]],
  ])("refuses a class on %s", (_name, entry) => {
    const payload = encodeBase64Url(JSON.stringify(["bp", [entry]]));
    expect(decodePortfolio(`#v4.${payload}`)).toEqual({
      ok: false,
      reason: "invalid-entry",
    });
  });

  it("still refuses the same fund twice, whatever class each was typed as", () => {
    const payload = encodeBase64Url(
      JSON.stringify([
        "bp",
        [
          ["f", "VOO", 5000, "VFIAX"],
          ["f", "VOO", 5000, "VFINX"],
        ],
      ]),
    );
    expect(decodePortfolio(`#v4.${payload}`)).toEqual({
      ok: false,
      reason: "invalid-entry",
    });
  });

  it("projects onto the funds-only comparison view by the published ticker", () => {
    const decoded = decodeComparison(`#${encodePortfolio(portfolio(typed))}`);
    expect(decoded.ok && decoded.a.map((fund) => fund.ticker)).toEqual([
      "VOO",
      "VTI",
      "BND",
    ]);
  });

  it("keeps a twelve-fund class portfolio far inside the length cap", () => {
    const many: PortfolioEntry[] = Array.from({ length: 12 }, (_, index) => ({
      kind: "fund" as const,
      key: `FUND${index}`,
      amount: 833,
      cls: `CLASS${index}X`,
    }));
    expect(encodePortfolio(portfolio(many)).length).toBeLessThan(MAX_FRAGMENT_CHARS / 4);
  });
});

describe("v5: the share class on a comparison", () => {
  // Written out by hand and encoded outside this codec, so the bytes are pinned.
  const url = (version: string, payload: unknown) =>
    `${version}.${encodeBase64Url(JSON.stringify(payload))}`;
  const classA = [{ ticker: "VOO", weight_bp: 10_000, cls: "VFIAX" }];
  const classB = [
    { ticker: "VOO", weight_bp: 6_000, cls: "VFINX" },
    { ticker: "VTI", weight_bp: 4_000 },
  ];

  it("writes v2, byte for byte, when no fund has a class", () => {
    expect(
      encodeComparison(
        [{ ticker: "VTI", weight_bp: 10_000 }],
        [{ ticker: "VT", weight_bp: 10_000 }],
      ),
    ).toBe(url("v2", { a: [["VTI", 10000]], b: [["VT", 10000]] }));
    expect(encodeComparison([{ ticker: "VTI", weight_bp: 10_000 }], [])).toBe(
      url("v1", [["VTI", 10000]]),
    );
  });

  it("writes v5 when a fund on either side has one, and reads both sides back", () => {
    const hash = encodeComparison(classA, classB);
    expect(hash).toBe(
      url("v5", {
        a: [["VOO", 10000, "VFIAX"]],
        b: [
          ["VOO", 6000, "VFINX"],
          ["VTI", 4000],
        ],
      }),
    );
    const decoded = decodeComparison(`#${hash}`);
    expect(decoded.ok && decoded.a).toEqual(classA);
    expect(decoded.ok && decoded.b).toEqual(classB);
    // A comparison opened on the ledger is side A, class and all.
    expect(decoded.ok && decoded.portfolio.entries).toEqual([
      { kind: "fund", key: "VOO", amount: 10_000, cls: "VFIAX" },
    ]);
  });

  it("keeps a class on a comparison with only a second side", () => {
    const decoded = decodeComparison(`#${encodeComparison([], classA)}`);
    expect(decoded.ok && decoded.a).toEqual([]);
    expect(decoded.ok && decoded.b).toEqual(classA);
  });

  it("writes a one-sided comparison with a class as a v4 portfolio", () => {
    const hash = encodeComparison(classA, []);
    expect(hash).toBe(url("v4", ["bp", [["f", "VOO", 10000, "VFIAX"]]]));
    const decoded = decodeComparison(`#${hash}`);
    expect(decoded.ok && decoded.a).toEqual(classA);
  });

  it("projects a dollar portfolio onto the comparison with its classes", () => {
    // $750 of VOO (as VFIAX) and $250 of VTI are 75% and 25%.
    expect(
      fundWeights({
        mode: "usd",
        entries: [
          { kind: "fund", key: "VOO", amount: 75_000, cls: "VFIAX" },
          { kind: "fund", key: "VTI", amount: 25_000 },
        ],
      }),
    ).toEqual([
      { ticker: "VOO", weight_bp: 7_500, cls: "VFIAX" },
      { ticker: "VTI", weight_bp: 2_500 },
    ]);
  });

  it.each([
    ["a third element under v2", "v2", ["VOO", 10000, "VFIAX"]],
    ["a class equal to the fund", "v5", ["VOO", 10000, "VOO"]],
    ["a class that is not a ticker", "v5", ["VOO", 10000, "vf iax"]],
    ["a class that is not text", "v5", ["VOO", 10000, 7]],
    ["a fourth element", "v5", ["VOO", 10000, "VFIAX", 1]],
  ])("refuses %s rather than half-reading it", (_what, version, row) => {
    expect(decodeComparison(`#${url(version, { a: [row], b: [] })}`)).toEqual({
      ok: false,
      reason: "invalid-entry",
    });
  });
});
