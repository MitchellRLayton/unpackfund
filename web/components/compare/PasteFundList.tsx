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
 * only, percentages only, and no cash row. The preview refuses what this page cannot
 * write, so a line the button counts is a line the add will actually make.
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
 * worked and names the ones that did not, rather than leaving a mix in a state nobody
 * chose. That is `HoldingsPane.applyPaste`'s rule, kept here line for line.
 *
 * Both columns mount at once, so every DOM id comes from `useId()`: two `Paste a list`
 * disclosures with the same hardcoded id would point one label at the other column's box.
 */
export function PasteFundList({
  label,
  entriesCount,
  present,
  catalog,
  release,
  tickersState,
  full,
  onPaste,
}: {
  /** `Mix A` or `Mix B`: the column this box writes to, and the name its refusals use. */
  label: string;
  /** How many funds this side holds now — the `MAX_HOLDINGS` cap is counted from here. */
  entriesCount: number;
  /** Tickers currently on this side, so a paste cannot duplicate one. */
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
  /** One atomic write of everything the paste resolved. */
  onPaste: (additions: FundWeight[]) => void;
}) {
  const textareaId = useId();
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
    const lines = previewPaste(parsePaste(pasteText), "bp", COMPARE_PASTE);
    const usable = lines.filter((line) => !line.problem);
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
    const taken = new Set(present);
    for (const line of usable) {
      if (entriesCount + additions.length >= MAX_HOLDINGS) {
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

    if (additions.length > 0) {
      onPaste(additions);
      setPasteText("");
    }
    setFeedback({
      tone: problems.length > 0 ? "alert" : "quiet",
      title:
        additions.length === 0
          ? "Nothing from the paste could be added"
          : `Added ${formatCount(additions.length)} ${
              additions.length === 1 ? "fund" : "funds"
            }`,
      // The text stays in the box when nothing landed, so a typo can be corrected rather
      // than retyped from memory.
      body:
        problems.length > 0
          ? problems.join(" ")
          : "Check the amounts against your own split before sharing the link.",
    });
  }

  return (
    <div className="stack stack--tight">
      <details>
        <summary className="small muted">Paste a list</summary>
        <div className="field">
          <p className="field__hint" id={hintId}>
            One per line, like <span className="mono">VTI 60%</span> or{" "}
            <span className="mono">VXUS 40</span>. A bare number is a percent.
          </p>
          <textarea
            id={textareaId}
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
          {full ? (
            <p className="field__hint">
              A mix holds up to {MAX_HOLDINGS} funds. Remove one to add another.
            </p>
          ) : null}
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
