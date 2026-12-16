"use client";

import { useState } from "react";
import type { ReactNode } from "react";

import { InfoTip } from "@/components/feedback/InfoTip";
import { Term } from "@/components/prose/Term";
import { TableScroll } from "@/components/TableScroll";
import { effectiveWords } from "@/lib/effective-holdings-view";
import {
  formatCount,
  formatDateLong,
  formatFeeAverage,
  formatKnownShare,
  formatRatio,
  formatShare,
} from "@/lib/format";

import styles from "./compare.module.css";
import type {
  BlendResult,
  ColumnFacts,
  CompareProfile,
  MixFacts,
} from "./compare-metrics";
import { DeltaCell, RiskDot } from "./compare-ui";

/** A figure the 60% line withholds. */
function traced(value: number | null, format: (value: number) => string): string {
  return value === null ? "Withheld" : format(value);
}

/** A figure this release may simply not carry. */
function known<T>(value: T | null, format: (value: T) => string): string {
  return value === null ? "—" : format(value);
}

function behaves(column: ColumnFacts): ReactNode {
  if (column.effective.core === null) return "Withheld";
  return (
    <span className={styles.withDot}>
      <RiskDot band={column.band} />
      {effectiveWords(column.effective.core)}
    </span>
  );
}

function fee(column: ColumnFacts): string {
  if (!column.fee) return "Not stated";
  const share = `${formatKnownShare(column.fee.knownPct)} known`;
  return column.fee.average === null
    ? `Withheld (${share})`
    : `${formatFeeAverage(column.fee.average)} (${share})`;
}

const largest = (column: ColumnFacts) =>
  column.top1 === null
    ? "Withheld"
    : `${column.top1.ticker ?? column.top1.name} (${formatShare(column.top1.weight)})`;

const structure = (mix: MixFacts) =>
  mix.flattened ? "Fund-of-funds (flattened)" : "Direct holdings";

interface Line {
  label: ReactNode;
  key: string;
  /** One value per column; or `both` when the figure belongs to the pair. */
  cell?: (column: ColumnFacts) => ReactNode;
  a?: ReactNode;
  b?: ReactNode;
  both?: ReactNode;
  /** The difference column: a signed `A − B`, or words. */
  diff?: string | { a: number | null; b: number | null };
  blend?: ReactNode;
}

/**
 * Both mixes and, on request, the current blend, in one table. Every cell is read from the
 * same column facts the panels above draw, so a figure cannot differ between them.
 */
export function StructuralScorecard({
  profile,
  blend,
}: {
  profile: CompareProfile;
  blend: BlendResult;
}) {
  const [showBlend, setShowBlend] = useState(true);
  const { a, b, breadth } = profile;
  const split = `${blend.alphaPct}/${blend.betaPct}`;
  const columns = showBlend ? 5 : 4;

  const share = (read: (column: ColumnFacts) => number | null) => ({
    cell: (column: ColumnFacts) => traced(read(column), formatShare),
    diff: { a: read(a), b: read(b) },
  });

  const groups: Array<{ title: string; lines: Line[] }> = [
    {
      title: "Diversification & concentration",
      lines: [
        {
          key: "companies",
          label: "Companies owned",
          cell: (column) => formatCount(column.effective.companies),
          diff: `${formatCount(profile.sharedCount)} shared`,
        },
        {
          key: "core",
          label: <Term name="effective-holdings">Behaves like (core, 1 / HHI)</Term>,
          cell: behaves,
          diff:
            breadth === null
              ? "—"
              : breadth.broader === "same"
                ? "Similar"
                : `${breadth.factor.toFixed(1)}× broader: ${breadth.broader === "A" ? a.label : b.label}`,
        },
        {
          key: "broad",
          label: <Term name="broad">Broad breadth (exp H)</Term>,
          cell: (column) => traced(column.effective.broad, effectiveWords),
        },
        {
          key: "hhi",
          label: "Herfindahl index (HHI)",
          cell: (column) => traced(column.hhi, (value) => formatRatio(value, 4)),
          diff: "lower = flatter",
        },
        {
          key: "band",
          label: "Single-company risk band",
          cell: (column) => column.band?.label ?? "Withheld",
        },
        {
          key: "top10",
          label: <Term name="top-10">Top 10 holdings</Term>,
          ...share((column) => column.top10),
        },
        { key: "top25", label: "Top 25 holdings", ...share((column) => column.top25) },
        { key: "top50", label: "Top 50 holdings", ...share((column) => column.top50) },
        {
          key: "k50",
          label: "Half of traced money in top N",
          cell: (column) => traced(column.k50, formatCount),
          diff: "companies",
        },
        { key: "top1", label: "Largest holding", cell: largest },
      ],
    },
    {
      title: "Overlap & structural similarity",
      lines: [
        {
          key: "overlap",
          label: <Term name="overlap">Holdings overlap (Σ min)</Term>,
          both: `${formatShare(profile.overlapPct)} (${profile.overlapBand.label})`,
          diff: `${formatCount(profile.sharedCount)} shared`,
          blend: `${formatShare(blend.overlapWithA)} with ${a.label} · ${formatShare(blend.overlapWithB)} with ${b.label}`,
        },
        {
          key: "active",
          label: (
            <>
              Active share (½ Σ |wA − wB|)
              <InfoTip label="Active share">
                Half the summed company-by-company weight differences between the two
                mixes, over traced companies.
              </InfoTip>
            </>
          ),
          both: formatShare(profile.activeShare),
          diff: "0% = identical",
          blend: "—",
        },
        {
          key: "tilt",
          label: "Unique weight tilt",
          a: formatShare(profile.onlyA),
          b: formatShare(profile.onlyB),
          diff: { a: profile.onlyA, b: profile.onlyB },
          blend: "—",
        },
      ],
    },
    {
      title: "Geography & size exposure",
      lines: [
        {
          key: "nonus",
          label: "Non-US share (DM + EM)",
          cell: (column) => known(column.nonUs, formatShare),
          diff: { a: a.nonUs, b: b.nonUs },
        },
        {
          key: "countries",
          label: "Countries (≥ 0.01% weight)",
          cell: (column) => known(column.countryCount, formatCount),
          diff: "domiciles",
        },
        {
          key: "midmicro",
          label: "Mid, small & micro share",
          cell: (column) => known(column.midMicro, formatShare),
          diff: { a: a.midMicro, b: b.midMicro },
        },
      ],
    },
    {
      title: "Cost, structure & filing provenance",
      lines: [
        {
          key: "fee",
          label: "Stated annual fee",
          cell: fee,
          diff: { a: a.fee?.average ?? null, b: b.fee?.average ?? null },
        },
        ...(profile.hasNonEquity
          ? [
              {
                key: "equity",
                label: "Equity share",
                cell: (column: ColumnFacts) => formatShare(column.equityShare),
                diff: { a: a.equityShare, b: b.equityShare },
              },
            ]
          : []),
        {
          key: "structure",
          label: "Filing structure",
          a: structure(a),
          b: structure(b),
          diff: "SEC N-PORT",
          blend: "Combined",
        },
        {
          key: "coverage",
          label: <Term name="coverage">Traced to companies</Term>,
          cell: (column) => formatShare(column.coverage),
          diff: { a: a.coverage, b: b.coverage },
        },
        {
          key: "oldest",
          label: "Oldest filing",
          cell: (column) => known(column.oldest, formatDateLong),
          diff: "N-PORT",
        },
      ],
    },
  ];

  return (
    <section className="panel" aria-labelledby="compare-scorecard-title">
      <div className="panel__head">
        <div className={styles.panelHeadGroup}>
          <h2 id="compare-scorecard-title" className="panel__title">
            Structural scorecard
          </h2>
          <span className="small muted">
            Concentration, overlap, geography, size and fees in one table
          </span>
        </div>
        <button
          type="button"
          className="btn btn--sm"
          aria-pressed={showBlend}
          onClick={() => setShowBlend((shown) => !shown)}
        >
          Show {split} blend
        </button>
      </div>

      <div className="panel__body">
        <TableScroll label="Scorecard table">
          <table className={`table ${styles.compact} ${styles.scorecard}`}>
            <caption className="visually-hidden">
              {a.label} and {b.label} compared
              {showBlend ? `, with the ${split} blend` : ""}.
            </caption>
            <thead>
              <tr>
                <th scope="col">Metric</th>
                <th scope="col" className="num">
                  {a.label}
                </th>
                <th scope="col" className="num">
                  {b.label}
                </th>
                <th scope="col" className="num">
                  Diff (A − B)
                </th>
                {showBlend ? (
                  <th scope="col" className={`num ${styles.blendCell}`}>
                    {split} blend
                  </th>
                ) : null}
              </tr>
            </thead>
            {groups.map((group) => (
              <tbody key={group.title}>
                <tr className={styles.scoreGroup}>
                  <th scope="rowgroup" colSpan={columns}>
                    {group.title}
                  </th>
                </tr>
                {group.lines.map((line) => (
                  <tr key={line.key}>
                    <th scope="row">{line.label}</th>
                    {line.both !== undefined ? (
                      <td className="num" colSpan={2}>
                        {line.both}
                      </td>
                    ) : (
                      <>
                        <td className="num">{line.cell ? line.cell(a) : line.a}</td>
                        <td className="num">{line.cell ? line.cell(b) : line.b}</td>
                      </>
                    )}
                    {typeof line.diff === "object" ? (
                      <DeltaCell a={line.diff.a} b={line.diff.b} />
                    ) : (
                      <td className="num muted">{line.diff ?? "—"}</td>
                    )}
                    {showBlend ? (
                      <td className={`num ${styles.blendCell}`}>
                        {line.cell ? line.cell(blend) : line.blend}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </TableScroll>
        {a.fee || b.fee ? (
          <p className="small muted">
            Each fee is the one stated for the share class entered; a fund entered by its
            published ticker is read as that ticker. Another class of the same fund can
            charge a different fee.
          </p>
        ) : null}
      </div>
    </section>
  );
}
