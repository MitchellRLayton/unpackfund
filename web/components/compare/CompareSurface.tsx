"use client";

import Link from "next/link";
import { useCallback, useId, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { formatCount } from "@/lib/format";
import { encodeComparison } from "@/lib/fragment";
import { writeComparison } from "@/lib/fragment-store";
import { tallyOf } from "@/lib/holdings";
import { useOverlap } from "@/lib/use-overlap";
import type { FundWeight } from "@/lib/types";
import {
  useCatalogue,
  useCompanySizes,
  useCountries,
  useFunds,
  useRelease,
  useTickers,
} from "@/lib/use-release";
import { useComparison, type Side } from "@/lib/use-comparison";

import { InfoTip } from "@/components/feedback/InfoTip";
import { useProvider } from "@/components/lenses/provider-preference";
import { useTopbarSlot } from "@/components/shell/use-topbar-slot";

import { CompactMixBar } from "./CompactMixBar";
import styles from "./compare.module.css";
import { Notice } from "./compare-ui";
import { ComparisonReport } from "./ComparisonReport";
import { MixColumn } from "./MixColumn";
import {
  coverageGap,
  describePartial,
  joinWithAnd,
  mixTotals,
  sourceTickers,
} from "./result";
import { scaleToWhole, splitEvenly } from "./sides";

/** Starting points for an empty page: each is an ordinary link the visitor can edit. */
const EXAMPLES: ReadonlyArray<{ label: string; a: FundWeight[]; b: FundWeight[] }> = [
  {
    label: "AVGV vs VOO",
    a: [{ ticker: "AVGV", weight_bp: 10_000 }],
    b: [{ ticker: "VOO", weight_bp: 10_000 }],
  },
  {
    label: "VTI + VXUS vs VT",
    a: [
      { ticker: "VTI", weight_bp: 6_000 },
      { ticker: "VXUS", weight_bp: 4_000 },
    ],
    b: [{ ticker: "VT", weight_bp: 10_000 }],
  },
  {
    label: "QQQM vs SCHD",
    a: [{ ticker: "QQQM", weight_bp: 10_000 }],
    b: [{ ticker: "SCHD", weight_bp: 10_000 }],
  },
];

/**
 * `/compare`: two mixes on one page, and what differs between them — markets, company
 * size, concentration, overlap and fees, with the companies themselves folded last.
 *
 * The page is a function of the URL fragment and the published release, nothing
 * else — no storage, no request of its own beyond the data every page loads. Both
 * sides are the same `MixColumn`, and the answer is `buildOverlap`'s number printed
 * as it comes back, because a comparison whose headline disagreed with its own table
 * by a basis point would be worse than no comparison.
 *
 * Once both sides are whole the builders fold into one line. They stay open while
 * anything needs the visitor's attention, and never fold under their hands.
 *
 * The one structural rule: the answer is withheld rather than normalised. A side
 * that does not total 100%, and a fund whose coverage withholds its weights, both
 * stop the number — and the page says which side, or which fund, in words.
 */
export function CompareSurface() {
  const comparison = useComparison();
  const release = useRelease();
  const descriptor = release.status === "ready" ? release.data : null;
  const tickers = useTickers(descriptor);
  const catalog = tickers.status === "ready" ? tickers.data : [];

  // The catalogue is 180 KB of names; it is fetched the first time someone types in
  // an add field, not on load. Suggestions are a convenience — a typed ticker still
  // resolves without it.
  const [namesWanted, setNamesWanted] = useState(false);
  const catalogueState = useCatalogue(namesWanted ? descriptor : null);
  const countries = useCountries(descriptor);
  // The same convention the Markets lens shows: one choice, read from the URL.
  const { provider, setProvider } = useProvider();

  const allTickers = useMemo(() => {
    const seen = new Set<string>();
    for (const entry of [...comparison.a, ...comparison.b]) seen.add(entry.ticker);
    return [...seen].sort();
  }, [comparison.a, comparison.b]);

  const { funds, pending, error } = useFunds(descriptor, allTickers);

  const names = useMemo(
    () => new Map(funds.map((fund) => [fund.ticker, fund.name] as const)),
    [funds],
  );
  const coverage = useMemo(
    () => new Map(funds.map((fund) => [fund.ticker, fund.coverage_pct] as const)),
    [funds],
  );
  const byTicker = useMemo(
    () => new Map(funds.map((fund) => [fund.ticker, fund] as const)),
    [funds],
  );
  const asOfs = useMemo(
    () => new Map(funds.map((fund) => [fund.ticker, fund.as_of] as const)),
    [funds],
  );

  const tallyA = useMemo(
    () =>
      tallyOf(
        "bp",
        comparison.a.map((entry) => entry.weight_bp),
      ),
    [comparison.a],
  );
  const tallyB = useMemo(
    () =>
      tallyOf(
        "bp",
        comparison.b.map((entry) => entry.weight_bp),
      ),
    [comparison.b],
  );

  const fundsA = useMemo(
    () => comparison.a.flatMap((entry) => byTicker.get(entry.ticker) ?? []),
    [comparison.a, byTicker],
  );
  const fundsB = useMemo(
    () => comparison.b.flatMap((entry) => byTicker.get(entry.ticker) ?? []),
    [comparison.b, byTicker],
  );

  const bothSides = comparison.a.length > 0 && comparison.b.length > 0;
  const loaded =
    descriptor !== null &&
    pending.length === 0 &&
    error === null &&
    fundsA.length === comparison.a.length &&
    fundsB.length === comparison.b.length;
  const canCompare = loaded && bothSides && tallyA.complete && tallyB.complete;

  const gap = useMemo(
    () => (canCompare ? coverageGap(fundsA, fundsB) : { suppressed: [], partial: [] }),
    [canCompare, fundsA, fundsB],
  );

  const sideA = useMemo(() => {
    const weightsBp = Object.fromEntries(
      comparison.a.map((entry) => [entry.ticker, entry.weight_bp]),
    );
    return { funds: fundsA, weightsBp };
  }, [fundsA, comparison.a]);

  const sideB = useMemo(() => {
    const weightsBp = Object.fromEntries(
      comparison.b.map((entry) => [entry.ticker, entry.weight_bp]),
    );
    return { funds: fundsB, weightsBp };
  }, [fundsB, comparison.b]);

  const {
    overlap,
    computing: overlapComputing,
    error: overlapError,
  } = useOverlap(canCompare && gap.suppressed.length === 0, sideA, sideB);
  const sizesState = useCompanySizes(
    canCompare && gap.suppressed.length === 0 ? descriptor : null,
  );

  const sources = useMemo(
    () =>
      overlap
        ? {
            a: sourceTickers(overlap.ledgerA.rows),
            b: sourceTickers(overlap.ledgerB.rows),
          }
        : { a: new Map<string, string[]>(), b: new Map<string, string[]>() },
    [overlap],
  );

  const valid =
    comparison.ready &&
    comparison.problem === null &&
    bothSides &&
    tallyA.complete &&
    tallyB.complete;
  const blocked = error !== null || gap.suppressed.length > 0 || overlapError !== null;
  // Once the builders have been needed they stay open until the visitor folds them: a
  // mix reaching 100% mid-edit must not take away the field being typed in.
  const [pinned, setPinned] = useState(false);
  if (comparison.ready && (!valid || blocked) && !pinned) setPinned(true);
  // Nothing is drawn before the link is read, so a shared comparison never flashes two
  // empty builders on its way in.
  const showEditor = comparison.ready && (!valid || blocked || pinned);
  const editorId = useId();

  // Held here so the split survives a recalculation after an edit.
  const [alphaPct, setAlphaPct] = useState(50);

  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const copyLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }, []);

  /**
   * Rewrite one side wholesale, for the two buttons that do (`scaleToWhole` and
   * the store's own `equalise`). `useComparison` has no replace mutator, and a
   * sequence of `setWeightBp` calls would each build its next list from the same
   * snapshot and undo the one before, so the write goes through the store's single
   * writer with both sides in hand. Nothing else on the page writes directly.
   */
  const replaceSide = useCallback(
    (side: Side, next: FundWeight[]) => {
      writeComparison(
        side === "a" ? next : comparison.a,
        side === "b" ? next : comparison.b,
      );
    },
    [comparison.a, comparison.b],
  );

  const bothEmpty = comparison.a.length === 0 && comparison.b.length === 0;
  const shortSides = [
    { label: "Mix A", tally: tallyA },
    { label: "Mix B", tally: tallyB },
  ].filter((side) => !side.tally.complete);
  const shortHeadline =
    shortSides.length === 2
      ? "Not yet: both mixes have to total 100%."
      : `Not yet: ${shortSides[0]?.label ?? "each mix"} has to total 100%.`;

  let result: ReactNode = null;
  let report: ReactNode = null;
  if (!comparison.ready) {
    result = <p className="small muted">Reading the link…</p>;
  } else if (comparison.problem) {
    result = (
      <Notice
        title="This link could not be read."
        body={`${comparison.problem} Start a comparison below, or clear the address bar and load the page again.`}
      />
    );
  } else if (release.status === "error") {
    result = (
      <Notice
        title="The fund data could not be loaded."
        body={`${release.error.message} Reload the page to try again.`}
      />
    );
  } else if (release.status === "loading") {
    result = <p className="small muted">Loading the fund data…</p>;
  } else if (error) {
    result = (
      <Notice
        title="A fund could not be read."
        body={`${error.message} The comparison is withheld while a fund it names is missing.`}
      />
    );
  } else if (pending.length > 0) {
    result = (
      <p className="small muted">
        {pending.length > 4
          ? `Loading ${formatCount(pending.length)} funds…`
          : `Loading ${joinWithAnd(pending)}…`}
      </p>
    );
  } else if (!bothSides) {
    const filled = comparison.a.length > 0 ? "a" : "b";
    const filledLabel = filled === "a" ? "Mix A" : "Mix B";
    const emptyLabel = filled === "a" ? "Mix B" : "Mix A";
    const portfolio = filled === "a" ? comparison.a : comparison.b;
    result = (
      <div className="stack stack--tight">
        <div className="answer">
          <p className="answer__sentence">This is a portfolio, not a comparison.</p>
          <p className="answer__note">
            Only {filledLabel} has funds. A comparison needs both sides: add funds to{" "}
            {emptyLabel}, and the companies the two mixes hold in common appear here, with
            the share of each mix they account for.
          </p>
        </div>
        <p className="small">
          {/* A document load, not `Link`: its history write fires no fragment event, so
              the next page would read this page's cached fragment and show nothing. */}
          <a href={`/x/#${encodeComparison(portfolio, [])}`}>
            Open {filledLabel} in the X-Ray
          </a>
        </p>
      </div>
    );
  } else if (shortSides.length > 0) {
    result = (
      <div className="stack stack--tight">
        <div className="answer">
          <p className="answer__sentence">{shortHeadline}</p>
          {/* CN_COMPARE_NOT_100. The refusal's reasoning is methodology#overlap (MA-11). */}
          <p className="answer__note">
            {mixTotals(shortSides)} Scale to 100% to compare.
          </p>
        </div>
      </div>
    );
  } else if (gap.suppressed.length > 0) {
    result = (
      <div className="answer">
        {/* CN_COMPARE_WITHHELD. Why a floor withholds the figure lives at
            methodology#overlap (MA-12), not on every withheld page. */}
        <p className="answer__sentence">
          Overlap withheld: {joinWithAnd(gap.suppressed.map((fund) => fund.ticker))}{" "}
          {gap.suppressed.length === 1 ? "is" : "are"} under 60% traced.
        </p>
      </div>
    );
  } else if (overlapError) {
    result = <Notice title="The overlap could not be calculated." body={overlapError} />;
  } else if (overlapComputing) {
    result = <p className="small muted">Comparing holdings…</p>;
  } else if (overlap) {
    report = (
      <ComparisonReport
        overlap={overlap}
        entriesA={comparison.a}
        entriesB={comparison.b}
        fundsA={fundsA}
        fundsB={fundsB}
        countries={countries}
        sizes={sizesState.status === "ready" ? sizesState.data : null}
        provider={provider}
        onProvider={setProvider}
        asOf={descriptor?.as_of}
        sources={sources}
        partial={gap.partial.length > 0 ? describePartial(gap.partial) : null}
        alphaPct={alphaPct}
        onAlpha={setAlphaPct}
      />
    );
  } else {
    result = <p className="small muted">The overlap is not available.</p>;
  }

  const topbarSlot = useTopbarSlot();
  /** One Share control, wherever there is room for it: the top bar, the mix bar or the title. */
  const share = (className: string, wrapper: string | undefined) => (
    <div className={wrapper}>
      <button type="button" className={className} onClick={copyLink}>
        Share
      </button>
      <InfoTip label="Share">
        Your comparison lives only in this link. Nothing is saved.
      </InfoTip>
      <span className={styles.copyStatus} role="status">
        {copyState === "copied"
          ? "Link copied. Your comparison lives only in this link."
          : copyState === "failed"
            ? "Copy failed — the address bar holds the same link."
            : ""}
      </span>
    </div>
  );

  return (
    <div className="stack stack--loose">
      {topbarSlot
        ? createPortal(
            share("btn btn--sm btn--primary", "app-topbar__actions"),
            topbarSlot,
          )
        : null}
      <header className="stack stack--tight">
        <div className={styles.head}>
          <h1 className="title">Compare two mixes</h1>
          {topbarSlot || valid ? null : share("btn btn--primary", styles.headActions)}
        </div>
        {valid ? (
          <CompactMixBar
            a={comparison.a}
            b={comparison.b}
            onSwap={comparison.swap}
            editing={showEditor}
            editorId={editorId}
            onToggleEdit={blocked ? undefined : () => setPinned(!pinned)}
          >
            {topbarSlot ? null : share("btn btn--sm btn--primary", styles.headActions)}
          </CompactMixBar>
        ) : (
          <p className="lede">
            Markets, company size, concentration, overlap and fees for two mixes of funds,
            side by side.
          </p>
        )}
      </header>

      {showEditor ? (
        <div id={editorId} className="stack stack--tight">
          <div className={styles.columns}>
            <MixColumn
              headingId="mix-a-heading"
              label="Mix A"
              entries={comparison.a}
              tally={tallyA}
              names={names}
              coverage={coverage}
              asOfs={asOfs}
              present={comparison.a.map((entry) => entry.ticker)}
              catalog={catalog}
              release={release}
              catalogue={catalogueState.status === "ready" ? catalogueState.data : null}
              catalogueState={catalogueState}
              tickersState={tickers}
              onNeedNames={() => setNamesWanted(true)}
              onAdd={(ticker, cls) => comparison.add("a", ticker, cls)}
              onPaste={(additions) => comparison.append("a", additions)}
              onRemove={(ticker) => comparison.remove("a", ticker)}
              onWeight={(ticker, weightBp) =>
                comparison.setWeightBp("a", ticker, weightBp)
              }
              onScale={() => replaceSide("a", scaleToWhole(comparison.a))}
              onSplit={() => replaceSide("a", splitEvenly(comparison.a))}
              onClear={() => comparison.clear("a")}
            />
            <MixColumn
              headingId="mix-b-heading"
              label="Mix B"
              entries={comparison.b}
              tally={tallyB}
              names={names}
              coverage={coverage}
              asOfs={asOfs}
              present={comparison.b.map((entry) => entry.ticker)}
              catalog={catalog}
              release={release}
              catalogue={catalogueState.status === "ready" ? catalogueState.data : null}
              catalogueState={catalogueState}
              tickersState={tickers}
              onNeedNames={() => setNamesWanted(true)}
              onAdd={(ticker, cls) => comparison.add("b", ticker, cls)}
              onPaste={(additions) => comparison.append("b", additions)}
              onRemove={(ticker) => comparison.remove("b", ticker)}
              onWeight={(ticker, weightBp) =>
                comparison.setWeightBp("b", ticker, weightBp)
              }
              onScale={() => replaceSide("b", scaleToWhole(comparison.b))}
              onSplit={() => replaceSide("b", splitEvenly(comparison.b))}
              onClear={() => comparison.clear("b")}
            />
          </div>
          {bothSides && !valid ? (
            <div className={styles.swap}>
              <button
                type="button"
                className="btn btn--sm btn--quiet"
                onClick={comparison.swap}
              >
                Swap A and B
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {report ?? (
        <section className="stack stack--tight" aria-labelledby="overlap-heading">
          <h2 id="overlap-heading" className="eyebrow">
            The overlap
          </h2>
          {bothEmpty && comparison.ready ? (
            <div className="empty">
              <h2 className="empty__title">Nothing to compare yet</h2>
              <p className="small muted">
                Add a fund to each mix, or start from your portfolio.
              </p>
              <div className="row" role="group" aria-label="Example comparisons">
                {EXAMPLES.map((example) => (
                  <button
                    key={example.label}
                    type="button"
                    className="btn btn--sm"
                    onClick={() => {
                      setPinned(false);
                      writeComparison(example.a, example.b);
                    }}
                  >
                    Load {example.label}
                  </button>
                ))}
              </div>
              <p className="small">
                <Link href="/">Build a portfolio</Link>
              </p>
            </div>
          ) : (
            result
          )}
        </section>
      )}

      <p className="small">
        <Link href="/methodology/#overlap">How overlap is calculated</Link>
      </p>
    </div>
  );
}
