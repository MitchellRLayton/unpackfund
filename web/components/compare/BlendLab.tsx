"use client";

import { useId } from "react";
import type { ReactNode } from "react";

import { MARKET_BUCKETS, type MarketBucket } from "@/components/lenses/lens-math";
import { effectiveWords } from "@/lib/effective-holdings-view";
import {
  formatCount,
  formatFeeAverage,
  formatKnownShare,
  formatPct1,
  formatRatio,
  formatShare,
} from "@/lib/format";
import type { SizeBand } from "@/lib/types";

import styles from "./compare.module.css";
import type { BlendResult, CompareProfile } from "./compare-metrics";
import { CompareCurve } from "./CompareCurve";
import {
  BAND_SEGMENT,
  NEGLIGIBLE,
  RiskDot,
  StackedBar,
  TIER_SEGMENT,
} from "./compare-ui";
import { LinkedLegend, useLinked } from "@/components/charts/linked";

const PRESETS = [100, 75, 50, 25, 0] as const;

function Stat({ label, value, note }: { label: string; value: ReactNode; note: string }) {
  return (
    <div className={styles.stat}>
      <dt className={styles.statLabel}>{label}</dt>
      <dd className={styles.statValue}>{value}</dd>
      <dd className={styles.statNote}>{note}</dd>
    </div>
  );
}

function feeStat(blend: BlendResult): { value: string; note: string } {
  const fee = blend.fee;
  if (!fee) return { value: "—", note: "Fee not stated" };
  const known = `${formatKnownShare(fee.knownPct)} of fund weight known`;
  return fee.average === null
    ? { value: "Withheld", note: known }
    : { value: formatFeeAverage(fee.average), note: known };
}

function behavesNote(blend: BlendResult): string {
  if (!blend.band) return "Coverage below 60%";
  const hhi = blend.hhi === null ? "" : ` · HHI ${formatRatio(blend.hhi, 4)}`;
  return `${blend.band.label} · ${formatCount(blend.effective.companies)} companies${hhi}`;
}

function BlendedBars({
  blend,
  profile,
}: {
  blend: BlendResult;
  profile: CompareProfile;
}) {
  const marketLink = useLinked<MarketBucket>();
  const sizeLink = useLinked<SizeBand>();
  const { markets, size } = blend;
  const marketText = markets
    ? MARKET_BUCKETS.map((tier) => `${tier} ${formatPct1(markets.byTier[tier])}`)
    : [];
  const sizeText = size
    ? size.rows.map((row) => `${profile.bandLabels[row.band]} ${formatPct1(row.weight)}`)
    : [];

  return (
    <div className={styles.blendBars}>
      {markets ? (
        <div className="stack stack--tight">
          <p className={styles.statLabel}>Blended markets</p>
          <StackedBar
            description={`Blended markets: ${marketText.join(", ")}`}
            segments={MARKET_BUCKETS.map((tier) => ({
              key: tier,
              weight: markets.byTier[tier],
              className: TIER_SEGMENT[tier],
            }))}
            total={markets.placed}
            link={marketLink}
          />
          <LinkedLegend
            label="Blended markets"
            items={MARKET_BUCKETS.map((tier) => ({
              key: tier,
              label: `${tier} ${formatPct1(markets.byTier[tier])}`,
              swatch: TIER_SEGMENT[tier],
            }))}
            link={marketLink}
          />
          {markets.unplaced > NEGLIGIBLE ? (
            <p className="small muted">Not in the bar {formatPct1(markets.unplaced)}</p>
          ) : null}
        </div>
      ) : null}
      {size && size.placed > 0 ? (
        <div className="stack stack--tight">
          <p className={styles.statLabel}>Blended company size</p>
          <StackedBar
            description={`Blended company size: ${sizeText.join(", ")}`}
            segments={size.rows.map((row) => ({
              key: row.band,
              weight: row.weight,
              className: BAND_SEGMENT[row.band],
            }))}
            total={size.placed}
            link={sizeLink}
          />
          <LinkedLegend
            label="Blended company size"
            items={size.rows.map((row) => ({
              key: row.band,
              label: `${profile.bandLabels[row.band]} ${formatPct1(row.weight)}`,
              swatch: BAND_SEGMENT[row.band],
            }))}
            link={sizeLink}
          />
          {size.unplaced > NEGLIGIBLE ? (
            <p className="small muted">Not in the bar {formatPct1(size.unplaced)}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Any split of the two mixes, previewed. The footprint above and the scorecard below read
 * the same blend, so the three cannot show different splits.
 */
export function BlendLab({
  profile,
  blend,
  onAlpha,
}: {
  profile: CompareProfile;
  blend: BlendResult;
  onAlpha: (alphaPct: number) => void;
}) {
  const { a, b } = profile;
  const split = `${blend.alphaPct}/${blend.betaPct}`;
  const fee = feeStat(blend);
  const classNoteId = useId();
  const { core, broad } = blend.effective;

  return (
    <section className="panel" aria-labelledby="compare-blend-title">
      <div className="panel__head">
        <div className={styles.panelHeadGroup}>
          <h2 id="compare-blend-title" className="panel__title">
            Blend Lab — combine both mixes
          </h2>
          <span className="small muted">
            Preview any split of {a.label} and {b.label}.
          </span>
        </div>
        {/* A document load, not a client transition: the workspace reads the fragment
            when the page loads, and a pushed history entry would not make it re-read. */}
        <a
          href={blend.xrayHref}
          className="btn btn--sm"
          aria-describedby={blend.xrayClassNote ? classNoteId : undefined}
        >
          Open {split} blend in X-Ray →
        </a>
      </div>

      <div className="panel__body stack">
        {blend.xrayClassNote ? (
          <p id={classNoteId} className="small muted">
            {blend.xrayClassNote}
          </p>
        ) : null}
        <div className={styles.blendControls}>
          <div className="row" role="group" aria-label="Blend presets">
            {PRESETS.map((pct) => (
              <button
                key={pct}
                type="button"
                className="btn btn--sm"
                aria-pressed={blend.alphaPct === pct}
                onClick={() => onAlpha(pct)}
              >
                {pct === 100
                  ? `100% ${a.label}`
                  : pct === 0
                    ? `100% ${b.label}`
                    : `${pct}/${100 - pct}`}
              </button>
            ))}
          </div>
          <label className={styles.blendSliderWrap}>
            <span className="small">
              <strong>{blend.alphaPct}%</strong> {a.label} ·{" "}
              <strong>{blend.betaPct}%</strong> {b.label}
            </span>
            <input
              type="range"
              className={styles.blendSlider}
              min={0}
              max={100}
              step={5}
              value={blend.alphaPct}
              aria-label={`Blend percentage of ${a.label} versus ${b.label}`}
              aria-valuetext={`${blend.alphaPct}% ${a.label}, ${blend.betaPct}% ${b.label}`}
              onChange={(event) => onAlpha(Number(event.currentTarget.value))}
            />
          </label>
        </div>

        <BlendedBars blend={blend} profile={profile} />

        <dl className={styles.stats}>
          <Stat
            label="Behaves like"
            value={
              core === null ? (
                "Withheld"
              ) : (
                <>
                  <RiskDot band={blend.band} />
                  {effectiveWords(core)}
                </>
              )
            }
            note={behavesNote(blend)}
          />
          <Stat
            label="Top 10 share"
            value={blend.top10 === null ? "Withheld" : formatPct1(blend.top10)}
            note={
              blend.k50 === null
                ? "Coverage below 60%"
                : `Half of traced money in top ${formatCount(blend.k50)}${
                    blend.top1
                      ? ` · #1 ${blend.top1.ticker ?? blend.top1.name} ${formatPct1(blend.top1.weight)}`
                      : ""
                  }`
            }
          />
          <Stat
            label="Broad breadth"
            value={broad === null ? "Withheld" : effectiveWords(broad)}
            note="Entropy-weighted equal holdings"
          />
          <Stat label="Blended fee" value={fee.value} note={fee.note} />
        </dl>

        <p className="small">
          <strong>Parent overlap:</strong> This {split} blend shares{" "}
          {formatShare(blend.overlapWithA)} with {a.label} and{" "}
          {formatShare(blend.overlapWithB)} with {b.label}.
        </p>

        {a.curve.length > 0 || b.curve.length > 0 ? (
          <CompareCurve profile={profile} blend={blend} />
        ) : null}
      </div>
    </section>
  );
}
