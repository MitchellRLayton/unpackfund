"use client";

import { InfoTip } from "@/components/feedback/InfoTip";
import { TableScroll } from "@/components/TableScroll";
import { formatPct1, formatShare, formatSignedDelta } from "@/lib/format";
import type { SizeSplit } from "@/lib/size-split";
import type { SizeBand } from "@/lib/types";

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
import {
  LinkedLegend,
  linkedRow,
  Readout,
  RowKey,
  useLinked,
  type Linked,
} from "@/components/charts/linked";
import { SortHead, useColumnSort } from "@/components/charts/SortHead";

type SizeColumn = "band" | "a" | "b" | "delta";

function SizeBar({
  mix,
  split,
  labels,
  link,
}: {
  mix: MixFacts;
  split: SizeSplit;
  labels: CompareProfile["bandLabels"];
  link: Linked<SizeBand>;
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
      link={link}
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
  const link = useLinked<SizeBand>();
  const sort = useColumnSort<SizeColumn>();
  const { a, b, sizeRows, bandLabels } = profile;
  if (!a.size || !b.size || (a.size.placed <= 0 && b.size.placed <= 0)) return null;
  const unplaced = a.size.unplaced > NEGLIGIBLE || b.size.unplaced > NEGLIGIBLE;
  const lit = sizeRows.find((row) => row.band === link.active) ?? null;
  const rows = sort.order(sizeRows, {
    band: (x, y) => sizeRows.indexOf(x) - sizeRows.indexOf(y),
    a: (x, y) => x.weightA - y.weightA,
    b: (x, y) => x.weightB - y.weightB,
    delta: (x, y) => x.delta - y.delta,
  });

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
          <SizeBar mix={a} split={a.size} labels={bandLabels} link={link} />
          <SizeBar mix={b} split={b.size} labels={bandLabels} link={link} />
          <ScaleRow />
        </div>

        <LinkedLegend
          label="Company size bands"
          items={sizeRows.map((row) => ({
            key: row.band,
            label: row.label,
            swatch: BAND_SEGMENT[row.band],
          }))}
          link={link}
        />

        <Readout>
          {lit
            ? `${lit.label}: ${a.label} ${formatShare(lit.weightA)} · ${b.label} ${formatShare(lit.weightB)} · difference ${formatSignedDelta(lit.delta)}`
            : "Select a band to light it in both bars and in the table."}
        </Readout>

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
                <SortHead label="Band" column="band" sort={sort} />
                <SortHead label={a.label} column="a" sort={sort} numeric />
                <SortHead label={b.label} column="b" sort={sort} numeric />
                <SortHead
                  label="Diff"
                  column="delta"
                  sort={sort}
                  numeric
                  tip={
                    <InfoTip label="Difference" inline>
                      {`${a.label} minus ${b.label}`}
                    </InfoTip>
                  }
                />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.band} {...linkedRow(link, row.band)}>
                  <th scope="row">
                    <RowKey>
                      <Swatch className={BAND_SEGMENT[row.band]} />
                      {row.label}
                    </RowKey>
                  </th>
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
