"use client";

import { InfoTip } from "@/components/feedback/InfoTip";
import { TableScroll } from "@/components/TableScroll";
import { formatPct1, formatShare } from "@/lib/format";
import type { SizeSplit } from "@/lib/size-split";

import styles from "./compare.module.css";
import type { CompareProfile, MixFacts } from "./compare-metrics";
import {
  BAND_SEGMENT,
  BarRow,
  DeltaCell,
  NEGLIGIBLE,
  ScaleRow,
  Swatch,
} from "./compare-ui";

function SizeBar({
  mix,
  split,
  labels,
}: {
  mix: MixFacts;
  split: SizeSplit;
  labels: CompareProfile["bandLabels"];
}) {
  return (
    <BarRow
      label={mix.label}
      description={`${mix.label}: ${split.rows
        .map((row) => `${formatShare(row.weight)} ${labels[row.band]}`)
        .join(", ")}`}
      segments={split.rows.map((row) => ({
        key: row.band,
        weight: row.weight,
        className: BAND_SEGMENT[row.band],
      }))}
      total={split.placed}
    />
  );
}

/** The two parts of what a size bar leaves out, in the words the Markets lens uses. */
function outside(split: SizeSplit): string {
  return split.unsizedCompanies > NEGLIGIBLE
    ? `${formatShare(split.unsizedCompanies)} unsized companies, ${formatShare(split.otherUnplaced)} non-company or untraced`
    : "non-company or untraced";
}

/** Each mix across the five regional size bands, on one scale. */
export function SizePanel({ profile }: { profile: CompareProfile }) {
  const { a, b, sizeRows, bandLabels } = profile;
  if (!a.size || !b.size || (a.size.placed <= 0 && b.size.placed <= 0)) return null;
  const unplaced = a.size.unplaced > NEGLIGIBLE || b.size.unplaced > NEGLIGIBLE;

  return (
    <section className="panel" aria-labelledby="compare-size-title">
      <div className="panel__head">
        <h2 id="compare-size-title" className="panel__title">
          Company size
        </h2>
        <span className="chip">5 regional cap bands</span>
      </div>

      <div className="panel__body stack">
        <div className={styles.bars}>
          <SizeBar mix={a} split={a.size} labels={bandLabels} />
          <SizeBar mix={b} split={b.size} labels={bandLabels} />
          <ScaleRow />
        </div>

        <div className="legend">
          {sizeRows.map((row) => (
            <span key={row.band} className="legend__item">
              <Swatch className={BAND_SEGMENT[row.band]} />
              {row.label}
            </span>
          ))}
        </div>

        {a.giantLarge !== null &&
        b.giantLarge !== null &&
        a.midMicro !== null &&
        b.midMicro !== null ? (
          <p className="small">
            {bandLabels.giant} + {bandLabels.large}: {a.label} {formatPct1(a.giantLarge)}{" "}
            vs {b.label} {formatPct1(b.giantLarge)} · {bandLabels.mid}–{bandLabels.micro}:{" "}
            {a.label} {formatPct1(a.midMicro)} vs {b.label} {formatPct1(b.midMicro)}
          </p>
        ) : null}

        {unplaced ? (
          <p className="small muted">
            Not in the bars: {a.label} {formatShare(a.size.unplaced)} ({outside(a.size)}),{" "}
            {b.label} {formatShare(b.size.unplaced)} ({outside(b.size)}). Each bar shows
            its mix&apos;s placed weight.
          </p>
        ) : null}

        <TableScroll label="Company size compared">
          <table className={`table ${styles.compact}`}>
            <caption className="visually-hidden">
              Company size band comparison between {a.label} and {b.label}, as shares of
              each whole mix.
            </caption>
            <thead>
              <tr>
                <th scope="col">Band</th>
                <th scope="col" className="num">
                  {a.label}
                </th>
                <th scope="col" className="num">
                  {b.label}
                </th>
                <th scope="col" className="num">
                  Diff
                  <InfoTip label="Difference" inline>
                    {`${a.label} minus ${b.label}`}
                  </InfoTip>
                </th>
              </tr>
            </thead>
            <tbody>
              {sizeRows.map((row) => (
                <tr key={row.band}>
                  <th scope="row">{row.label}</th>
                  <td className="num">{formatShare(row.weightA)}</td>
                  <td className="num">{formatShare(row.weightB)}</td>
                  <DeltaCell a={row.weightA} b={row.weightB} />
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total placed</th>
                <td className="num">{formatShare(a.size.placed)}</td>
                <td className="num">{formatShare(b.size.placed)}</td>
                <DeltaCell a={a.size.placed} b={b.size.placed} />
              </tr>
            </tfoot>
          </table>
        </TableScroll>
      </div>
    </section>
  );
}
