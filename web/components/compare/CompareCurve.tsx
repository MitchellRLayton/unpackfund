"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";

import { invertRank, logGrid, resample, topShare } from "@/lib/concentration";
import { formatCount, formatPct1 } from "@/lib/format";

import styles from "./compare.module.css";
import type { BlendResult, CompareProfile, MixFacts } from "./compare-metrics";
import { Swatch } from "./compare-ui";
import { stepGapPath, stepPath, xOfRank, yOfShare, type Plot } from "./curve-path";

const MARGIN = { top: 14, right: 20, bottom: 34, left: 42 };
const Y_TICKS = [0, 0.25, 0.5, 0.75, 1];
const X_TICKS = [1, 10, 100, 1_000, 10_000];
const TABLE_RANKS = [1, 5, 10, 25, 50, 100, 250, 500, 1_000];

interface Series {
  key: "a" | "b" | "blend";
  label: string;
  curve: readonly number[];
  color: string;
  line: string | undefined;
}

/** `C[min(r, N)]`: past its last company a curve stays at all of its money. */
const shareAt = (curve: readonly number[], rank: number) =>
  curve[Math.min(rank, curve.length) - 1] ?? 1;

const halfOf = (mix: MixFacts) =>
  mix.k50 === null
    ? `${mix.label}’s curve is withheld (under 60% traced)`
    : `half of ${mix.label}’s traced money sits in its top ${formatCount(mix.k50)} companies`;

function sentence(profile: CompareProfile, blend: BlendResult): string {
  const both = `${halfOf(profile.a)}; ${halfOf(profile.b)}.`;
  const mixed =
    blend.k50 === null
      ? ""
      : ` The ${blend.alphaPct}/${blend.betaPct} blend reaches half at ${formatCount(blend.k50)}.`;
  return `${both.charAt(0).toUpperCase()}${both.slice(1)}${mixed}`;
}

/**
 * How fast money piles up in the largest companies, for both mixes and the blend.
 *
 * The numbers are `lib/concentration.ts`'s and the drawing is `curve-path.ts`'s. The
 * sentence, the legend and the table carry everything the lines show, so the chart is
 * never the only place a figure can be read. Shares are of each column's traced money.
 */
export function CompareCurve({
  profile,
  blend,
}: {
  profile: CompareProfile;
  blend: BlendResult;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [cursor, setCursor] = useState<{ rank: number; typed: boolean } | null>(null);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const split = `${blend.alphaPct}/${blend.betaPct}`;
  const all: Series[] = [
    {
      key: "a",
      label: profile.a.label,
      curve: profile.a.curve,
      color: "var(--fund-1)",
      line: styles.curveA,
    },
    {
      key: "b",
      label: profile.b.label,
      curve: profile.b.curve,
      color: "var(--fund-2)",
      line: styles.curveB,
    },
    {
      key: "blend",
      label: `${split} blend`,
      curve: blend.curve,
      color: "var(--ink)",
      line: styles.curveBlend,
    },
  ];
  const series = all.filter((entry) => entry.curve.length > 0);
  const maxRank = Math.max(1, ...series.map((entry) => entry.curve.length));
  const grid = logGrid(maxRank);
  const points = new Map(
    series.map((entry) => [entry.key, resample(entry.curve, grid)] as const),
  );

  const height = width > 0 && width < 640 ? 200 : 250;
  const plot: Plot = {
    left: MARGIN.left,
    top: MARGIN.top,
    width: Math.max(10, width - MARGIN.left - MARGIN.right),
    height: Math.max(10, height - MARGIN.top - MARGIN.bottom),
    maxRank,
  };
  const x = (rank: number) => xOfRank(rank, plot);
  const y = (share: number) => yOfShare(share, plot);
  const floor = plot.top + plot.height;

  const rank = cursor ? Math.min(cursor.rank, maxRank) : null;
  const readings =
    rank === null
      ? ""
      : series
          .map((entry) => `${entry.label} ${formatPct1(shareAt(entry.curve, rank))}`)
          .join(", ");
  const summary = sentence(profile, blend);

  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const current = rank ?? 1;
    const step: Record<string, number | null> = {
      ArrowRight: event.shiftKey ? current * 10 : current + 1,
      ArrowLeft: event.shiftKey ? Math.round(current / 10) : current - 1,
      Home: 1,
      End: maxRank,
      Escape: null,
    };
    if (!(event.key in step)) return;
    event.preventDefault();
    const next = step[event.key] ?? null;
    setCursor(
      next === null ? null : { rank: Math.min(maxRank, Math.max(1, next)), typed: true },
    );
  };

  const onPointerMove = (event: PointerEvent<SVGRectElement>) => {
    const box = event.currentTarget.ownerSVGElement?.getBoundingClientRect();
    if (!box || box.width <= 0) return;
    const px = ((event.clientX - box.left) / box.width) * width;
    setCursor({ rank: invertRank(px, plot.left, plot.width, maxRank), typed: false });
  };

  return (
    <div className={styles.curve}>
      <p className="small">
        <strong>How fast weight piles up:</strong> {summary}
      </p>

      <div className="legend">
        {series.map((entry) => (
          <span key={entry.key} className="legend__item">
            <Swatch color={entry.color} />
            {entry.label} (top 10 = {formatPct1(topShare(entry.curve, 10))} of traced)
          </span>
        ))}
      </div>

      <div ref={containerRef} className={styles.curvePlot}>
        {width > 0 ? (
          <svg
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={`${summary} Arrow keys read the shares at each rank.`}
            tabIndex={0}
            className={styles.curveSvg}
            onKeyDown={onKeyDown}
            onBlur={() => setCursor(null)}
          >
            {Y_TICKS.map((tick) => (
              <g key={tick}>
                <line
                  x1={plot.left}
                  x2={plot.left + plot.width}
                  y1={y(tick)}
                  y2={y(tick)}
                  className={styles.curveGrid}
                />
                <text
                  x={plot.left - 6}
                  y={y(tick) + 4}
                  textAnchor="end"
                  className={styles.curveTick}
                >
                  {Math.round(tick * 100)}%
                </text>
              </g>
            ))}
            {X_TICKS.filter((tick) => tick <= maxRank).map((tick) => (
              <g key={tick}>
                <line
                  x1={x(tick)}
                  x2={x(tick)}
                  y1={floor}
                  y2={floor + 5}
                  className={styles.curveAxis}
                />
                <text
                  x={x(tick)}
                  y={floor + 18}
                  textAnchor="middle"
                  className={styles.curveTick}
                >
                  {formatCount(tick)}
                </text>
              </g>
            ))}
            <text
              x={plot.left + plot.width / 2}
              y={height - 3}
              textAnchor="middle"
              className={styles.curveTick}
            >
              Companies, largest first (log scale)
            </text>

            <path
              d={stepGapPath(points.get("a") ?? [], points.get("b") ?? [], plot)}
              className={styles.curveGap}
            />
            {series.map((entry) => (
              <path
                key={entry.key}
                d={stepPath(points.get(entry.key) ?? [], plot)}
                className={entry.line}
              />
            ))}
            <line
              x1={plot.left}
              x2={plot.left + plot.width}
              y1={y(0.5)}
              y2={y(0.5)}
              className={styles.curveHalf}
            />
            {[profile.a, profile.b, blend].map((column, index) => {
              const entry = all[index];
              return column.k50 !== null && entry ? (
                <circle
                  key={entry.key}
                  cx={x(column.k50)}
                  cy={y(0.5)}
                  r={3.5}
                  style={{ fill: entry.color }}
                />
              ) : null;
            })}

            {rank !== null ? (
              <g>
                <line
                  x1={x(rank)}
                  x2={x(rank)}
                  y1={plot.top}
                  y2={floor}
                  className={styles.curveCrosshair}
                />
                {series.map((entry) => (
                  <circle
                    key={entry.key}
                    cx={x(rank)}
                    cy={y(shareAt(entry.curve, rank))}
                    r={3.5}
                    style={{ fill: entry.color }}
                  />
                ))}
              </g>
            ) : null}

            <rect
              x={plot.left}
              y={plot.top}
              width={plot.width}
              height={plot.height}
              fill="transparent"
              onPointerMove={onPointerMove}
              onPointerLeave={() => setCursor(null)}
            />
          </svg>
        ) : null}

        {width > 0 && rank !== null ? (
          <div
            className={styles.curveTooltip}
            aria-hidden="true"
            style={{
              left: x(rank),
              top: plot.top + 6,
              transform: x(rank) > width * 0.55 ? "translateX(-100%)" : undefined,
            }}
          >
            <p>
              <strong>Top {formatCount(rank)} companies</strong>
            </p>
            {series.map((entry) => (
              <p key={entry.key}>
                {entry.label}: {formatPct1(shareAt(entry.curve, rank))}
              </p>
            ))}
          </div>
        ) : null}
      </div>

      <p className="visually-hidden" aria-live="polite">
        {cursor?.typed && rank !== null
          ? `Top ${formatCount(rank)} companies: ${readings}.`
          : ""}
      </p>

      {/* A wrapper, because a table ignores the 1px width and would widen the page. */}
      <div className="visually-hidden">
        <table>
          <caption>Cumulative share of traced money by top-N companies</caption>
          <thead>
            <tr>
              <th scope="col">Top N</th>
              {series.map((entry) => (
                <th key={entry.key} scope="col">
                  {entry.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {TABLE_RANKS.filter((value) => value <= maxRank).map((value) => (
              <tr key={value}>
                <th scope="row">{formatCount(value)}</th>
                {series.map((entry) => (
                  <td key={entry.key}>{formatPct1(shareAt(entry.curve, value))}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
