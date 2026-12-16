"use client";

import { useId, useMemo, useState } from "react";

import { formatCount } from "@/lib/format";
import { MAX_HOLDINGS, resolveEntry } from "@/lib/holdings";
import { parsePaste, previewCounts, previewPaste, type PasteLine } from "@/lib/paste";
import type { FundWeight, ReleaseDescriptor } from "@/lib/types";
import type { LoadState } from "@/lib/use-release";

import styles from "./compare.module.css";
import { Notice } from "./compare-ui";

/**
 * What a side of `/compare` can hold, which is narrower than the Portfolio's list: funds
 * only, percentages only, and no cash row. `previewPaste` refuses those lines, so a dollar
 * or cash row never reaches the submit — but the button's count is only "lines the preview
 * could read": whether a symbol is a fund this release publishes is `resolveEntry`'s
 * question at submit, so the number the button shows can fall when the add actually runs.
 */
const COMPARE_PASTE = { allowCash: false, allowDollars: false } as const;

interface Feedback {
  tone: "alert" | "quiet";
  title: string;
  body: string;
}

/**
 * "Paste a list" on one mix: the Portfolio page's paste box, for one column of `/compare`.
 *
 * The syntax, the parsing and the per-line preview are `lib/paste`'s — the same module the
 * Portfolio page reads — because a visitor's list does not change when they change page,
 * and two parsers is how the two surfaces would drift. What differs is the *refusal*: this
 * page has no dollars toggle and cannot hold cash, so `previewPaste` is asked for the
 * Compare variant and the live preview refuses those lines instead of offering them and
 * failing later.
 *
 * Nothing is written until every line has been resolved against the release, and then the
 * whole list goes in one `onPaste` write — a paste that half-fails adds the lines that
 * resolved and names the ones the release refused, rather than leaving a mix in a state
 * nobody chose. That is the rule `HoldingsPane.applyPaste` keeps, and the notice reports
 * the count `onPaste` actually wrote rather than the count it hoped to: the store, not this
 * component, is the one that knows whether a row still fits.
 *
 * Both columns mount at once, so the id that ties the box to its hint comes from `useId()`:
 * a hardcoded one would describe the second column's box with the first column's hint.
 * These are the only two paste boxes the site renders on one page, so this is the only
 * place that collision is reachable.
 */
export function PasteFundList({
  label,
  present,
  catalog,
  release,
  tickersState,
  full,
  onPaste,
}: {
  /** `Mix A` or `Mix B`: the column this box writes to, and the name its refusals use. */
  label: string;
  /** Tickers currently on this side: the `MAX_HOLDINGS` cap and the duplicates both read it. */
  present: readonly string[];
  /** Published fund tickers, for `resolveEntry`. */
  catalog: string[];
  release: LoadState<ReleaseDescriptor>;
  /**
   * The ticker list's own load state. `catalog` is empty until it arrives, and an empty
   * catalogue is not a refusal: resolving against it would tell a correct ticker it is
   * "not in release". The paste waits, or reports the failure, instead.
   */
  tickersState: LoadState<string[]>;
  /** This side already holds `MAX_HOLDINGS` funds. */
  full: boolean;
  /** One atomic write of everything the paste resolved; returns how many rows it wrote. */
  onPaste: (additions: FundWeight[]) => number;
}) {
  const hintId = useId();

  const [pasteText, setPasteText] = useState("");
  const [pasting, setPasting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const pasteLines = useMemo(
    () =>
      pasteText.trim().length === 0
        ? []
        : previewPaste(parsePaste(pasteText), "bp", COMPARE_PASTE),
    [pasteText],
  );
  const pasteCounts = previewCounts(pasteLines);

  /**
   * Resolve every usable line against the release, then write the survivors in one go.
   *
   * `tickersState` is checked *before* any `resolveEntry` call, not after: while the
   * ticker list is loading the catalogue is empty, and resolving against an empty
   * catalogue refuses a perfectly good ticker as "not in release". A paste must not tell
   * the reader their funds do not exist because a fetch has not finished.
   */
  async function applyPaste() {
    // The same reading the preview is showing, not a second parse of the same text: what
    // the visitor is looking at is what this button acts on.
    const usable = pasteLines.filter((line) => !line.problem);
    if (usable.length === 0) return;
    if (tickersState.status === "error") {
      setFeedback({
        tone: "alert",
        title: "The fund list could not be read",
        body: tickersState.error.message,
      });
      return;
    }
    if (tickersState.status !== "ready") {
      setFeedback({
        tone: "quiet",
        title: "Still reading the fund list",
        body: "The release has not published its tickers yet. One moment.",
      });
      return;
    }

    setPasting(true);
    const additions: FundWeight[] = [];
    const problems: string[] = [];
    // `present` is the list this box was rendered against, so these two guards describe the
    // page the visitor was looking at. A same-side edit during the awaits below is caught by
    // `append`, which never writes a duplicate or a row past `MAX_HOLDINGS`.
    const taken = new Set(present);
    for (const line of usable) {
      if (present.length + additions.length >= MAX_HOLDINGS) {
        problems.push(`${label} holds at most ${formatCount(MAX_HOLDINGS)} funds.`);
        break;
      }
      const decision = await resolveEntry(
        line.label,
        {
          catalog,
          release,
          allowSecurities: false,
          allowCash: false,
          where: label,
        },
        [...taken],
      );
      if (!decision.ok) {
        problems.push(`${line.label}: ${decision.title}`);
        continue;
      }
      taken.add(decision.key);
      additions.push({
        ticker: decision.key,
        weight_bp: line.amount,
        ...(decision.cls === undefined ? {} : { cls: decision.cls }),
      });
    }
    setPasting(false);

    // The store is the writer, so it is the only thing that knows how many rows landed:
    // `append` drops a row the side gained while these lines were resolving, and the notice
    // must say what happened rather than what was hoped for. The text stays in the box when
    // nothing landed, so a typo can be corrected — or the paste retried — rather than
    // retyped from memory.
    const written = additions.length > 0 ? onPaste(additions) : 0;
    if (written > 0) setPasteText("");
    setFeedback({
      tone: problems.length > 0 ? "alert" : "quiet",
      title:
        written === 0
          ? "Nothing from the paste could be added"
          : `Added ${formatCount(written)} ${written === 1 ? "fund" : "funds"}`,
      body:
        problems.length > 0
          ? problems.join(" ")
          : written === 0
            ? // Every line resolved, so the only way the store wrote none of them is that
              // this side changed underneath the paste: it filled to its cap, or gained the
              // fund. Naming the cause it did not observe would be a guess, and so would an
              // instruction — re-adding is refused in either of those states — so the
              // sentence says what to look for instead.
              "Nothing was written: this side changed while the paste was resolving. Check whether a fund is already here, or the list is full."
            : "Check the amounts against your own split before sharing the link.",
    });
  }

  return (
    <div className="stack stack--tight">
      <details>
        <summary className="small muted">
          Paste a list
          {/* The add field names its column ("Add a fund to Mix A"), so the disclosure
           * does too — two of these open at once share one page. */}
          <span className="visually-hidden"> into {label}</span>
        </summary>
        <div className="field">
          <p className="field__hint" id={hintId}>
            One per line, like <span className="mono">VTI 60%</span> or{" "}
            <span className="mono">VXUS 40</span>. A bare number is a percent.
          </p>
          <textarea
            aria-label={`Funds to paste into ${label}, one per line`}
            aria-describedby={hintId}
            placeholder={"VTI 60%\nVXUS 40%"}
            value={pasteText}
            disabled={full}
            onChange={(event) => {
              setPasteText(event.target.value);
              // A new attempt is a new question: the last refusal stops describing it.
              setFeedback(null);
            }}
          />
          {pasteLines.length > 0 ? (
            <ul
              className={styles.pastePreview}
              aria-label={`What the paste will add to ${label}`}
            >
              {pasteLines.map((line: PasteLine, index) => (
                <li
                  key={`${line.raw}-${index}`}
                  className={`${styles.pasteLine} ${line.problem ? styles.pasteBad : styles.pasteOk}`}
                >
                  <span className="mono">{line.label}</span>
                  {/* A figure is flush right; a refusal is a sentence and starts where the
                   * label ends, so it can wrap without the block being pushed right. */}
                  <span
                    className={line.problem ? styles.pasteProblem : styles.pasteAmount}
                  >
                    {line.problem ?? line.amountText}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <div className={styles.pasteHelpers}>
            <button
              type="button"
              className="btn btn--sm"
              disabled={full || pasting || pasteCounts.usable === 0}
              onClick={() => void applyPaste()}
            >
              {pasting
                ? "Adding…"
                : `Add ${formatCount(pasteCounts.usable)} ${
                    pasteCounts.usable === 1 ? "fund" : "funds"
                  }`}
            </button>
            {pasteCounts.refused > 0 ? (
              <span className="small muted">
                {formatCount(pasteCounts.refused)} cannot be added
              </span>
            ) : null}
          </div>
        </div>
      </details>

      {feedback ? (
        <Notice
          tone={feedback.tone}
          role={feedback.tone === "alert" ? "alert" : "status"}
          title={feedback.title}
          body={feedback.body}
        />
      ) : null}
    </div>
  );
}
