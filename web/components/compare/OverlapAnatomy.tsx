"use client";

import { TableScroll } from "@/components/TableScroll";
import { formatCount, formatShare } from "@/lib/format";

import styles from "./compare.module.css";
import type { CompareProfile, MixFacts } from "./compare-metrics";
import { BarRow, NEGLIGIBLE, ScaleRow, Swatch } from "./compare-ui";

const UNIQUE = "var(--rule-strong)";

function AnatomyBar({
  mix,
  other,
  shared,
  unique,
  color,
}: {
  mix: MixFacts;
  other: MixFacts;
  shared: number;
  unique: number;
  color: string;
}) {
  return (
    <BarRow
      label={mix.label}
      description={`${mix.label}: ${formatShare(shared)} shared with ${other.label}, ${formatShare(unique)} unique tilt`}
      segments={[
        { key: "shared", weight: shared, color },
        { key: "unique", weight: unique, color: UNIQUE },
      ]}
    />
  );
}

/**
 * Each mix's traced weight in two parts: what both hold, and what leans one way.
 *
 * Both bars are drawn on the whole mix, so the shared segment is the same length in each,
 * which is what makes it one number. The two parts sum to the mix's traced weight
 * (`overlap + onlyA`), and the rest of the track is what was not traced to a company.
 */
export function OverlapAnatomy({ profile }: { profile: CompareProfile }) {
  const { a, b, overlapPct, onlyA, onlyB, overlapBand } = profile;
  const untraced = 1 - a.coverage > NEGLIGIBLE || 1 - b.coverage > NEGLIGIBLE;

  return (
    <section className="panel" aria-labelledby="compare-anatomy-title">
      <div className="panel__head">
        <div className={styles.panelHeadGroup}>
          <h2 id="compare-anatomy-title" className="panel__title">
            Overlap anatomy
          </h2>
          <span className={`small ${styles.mixSide}`}>
            <span
              className={styles.dot}
              style={{ background: overlapBand.token }}
              aria-hidden="true"
            />
            {overlapBand.label} · {overlapBand.gloss.toLowerCase()}
          </span>
        </div>
        <span className="chip">
          {formatCount(profile.sharedCount)} shared · {formatCount(profile.unionCount)}{" "}
          total
        </span>
      </div>

      <div className="panel__body stack">
        <div className={styles.bars}>
          <AnatomyBar
            mix={a}
            other={b}
            shared={overlapPct}
            unique={onlyA}
            color="var(--fund-1)"
          />
          <AnatomyBar
            mix={b}
            other={a}
            shared={overlapPct}
            unique={onlyB}
            color="var(--fund-2)"
          />
          <ScaleRow />
        </div>

        <div className="legend">
          <span className="legend__item">
            <Swatch color="var(--fund-1)" />
            Shared in {a.label} ({formatShare(overlapPct)})
          </span>
          <span className="legend__item">
            <Swatch color="var(--fund-2)" />
            Shared in {b.label} ({formatShare(overlapPct)})
          </span>
          <span className="legend__item">
            <Swatch color={UNIQUE} />
            Unique tilt
          </span>
        </div>

        <TableScroll label="Overlap breakdown">
          <table className={`table ${styles.compact} ${styles.anatomy}`}>
            <caption className="visually-hidden">
              Shared weight and each mix&apos;s unique tilt.
            </caption>
            <thead>
              <tr>
                <th scope="col">Part</th>
                <th scope="col" className="num">
                  Weight
                </th>
                <th scope="col" className="num">
                  Companies
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Shared weight (overlap)</th>
                <td className="num">{formatShare(overlapPct)}</td>
                <td className="num">{formatCount(profile.sharedCount)} in both</td>
              </tr>
              <tr>
                <th scope="row">Unique tilt in {a.label}</th>
                <td className="num">{formatShare(onlyA)}</td>
                <td className="num">
                  {formatCount(profile.onlyACount)} only in {a.label}
                </td>
              </tr>
              <tr>
                <th scope="row">Unique tilt in {b.label}</th>
                <td className="num">{formatShare(onlyB)}</td>
                <td className="num">
                  {formatCount(profile.onlyBCount)} only in {b.label}
                </td>
              </tr>
            </tbody>
          </table>
        </TableScroll>

        <p className="small muted">
          A unique tilt is the weight a mix has beyond the other&apos;s, company by
          company, so it includes extra weight in companies both hold.
          {untraced ? " The empty end of a bar is weight not traced to a company." : ""}
        </p>
      </div>
    </section>
  );
}
