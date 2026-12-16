"use client";

import { useMemo } from "react";

import { InfoTip } from "@/components/feedback/InfoTip";
import { Term } from "@/components/prose/Term";
import type { Provider } from "@/lib/country-tier";
import { formatCount, formatDateLong, formatShare } from "@/lib/format";
import type { Overlap } from "@/lib/overlap";
import type {
  CompanyCountryMaps,
  CompanySizes,
  FundDocument,
  FundWeight,
} from "@/lib/types";
import type { LoadState } from "@/lib/use-release";

import { BlendLab } from "./BlendLab";
import styles from "./compare.module.css";
import {
  buildCompareProfile,
  computeBlend,
  type CompareProfile,
} from "./compare-metrics";
import { Notice } from "./compare-ui";
import { FootprintPanel } from "./FootprintPanel";
import { MarketsPanel } from "./MarketsPanel";
import { OverlapAnatomy } from "./OverlapAnatomy";
import { OverlapTabs } from "./OverlapTabs";
import { SizePanel } from "./SizePanel";
import { StructuralScorecard } from "./StructuralScorecard";

function breadthClause(profile: CompareProfile): string {
  const { a, b, breadth } = profile;
  if (!breadth) return "";
  if (breadth.broader === "same") return ", and their breadth is similar";
  const broader = breadth.broader === "A" ? a.label : b.label;
  return `, and ${broader} is ${breadth.factor.toFixed(1)}× broader`;
}

/** The sentence the page exists to say, and what it was computed over. */
function Answer({
  profile,
  partial,
}: {
  profile: CompareProfile;
  partial: string | null;
}) {
  const { a, b } = profile;
  return (
    <div className="answer">
      <p className="answer__sentence">
        <strong>{a.label}</strong> and <strong>{b.label}</strong>{" "}
        <Term name="overlap">overlap</Term> by{" "}
        <strong>{formatShare(profile.overlapPct)}</strong> (
        {profile.overlapBand.label.toLowerCase()}){breadthClause(profile)}.
      </p>
      <p className="answer__note">
        {formatCount(profile.sharedCount)} shared of {formatCount(profile.unionCount)}{" "}
        companies · Active share {formatShare(profile.activeShare)}
        <InfoTip label="Active share">
          Half the summed company-by-company weight differences between the two mixes,
          over traced companies.
        </InfoTip>{" "}
        · <Term name="coverage">Covered</Term>: {a.label} {formatShare(a.coverage)},{" "}
        {b.label} {formatShare(b.coverage)}
        {profile.oldestOverall
          ? ` · Oldest holdings ${formatDateLong(profile.oldestOverall)}`
          : ""}
      </p>
      {partial ? <p className="answer__note">{partial}</p> : null}
    </div>
  );
}

function Differences({ profile }: { profile: CompareProfile }) {
  if (profile.highlights.length === 0) return null;
  return (
    <section className="stack stack--tight" aria-labelledby="compare-differences-title">
      <h2 id="compare-differences-title" className="eyebrow">
        Biggest differences
      </h2>
      <ul className={styles.differences}>
        {profile.highlights.map((item) => (
          <li key={item.id} className={styles.difference}>
            <span className={styles.statLabel}>{item.label}</span>
            <span className={styles.differenceValue}>{item.value}</span>
            <span className={styles.statNote}>{item.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * A comparison that can be shown: both sides whole, loaded and above the 60% line.
 *
 * Structure leads and companies come last. One profile and one blend are computed here
 * and handed down, so no two panels can disagree about a figure.
 */
export function ComparisonReport({
  overlap,
  entriesA,
  entriesB,
  fundsA,
  fundsB,
  countries,
  sizes,
  provider,
  onProvider,
  asOf,
  sources,
  partial,
  alphaPct,
  onAlpha,
}: {
  overlap: Overlap;
  entriesA: readonly FundWeight[];
  entriesB: readonly FundWeight[];
  fundsA: readonly FundDocument[];
  fundsB: readonly FundDocument[];
  countries: LoadState<CompanyCountryMaps>;
  sizes: CompanySizes | null;
  provider: Provider;
  onProvider: (next: Provider) => void;
  asOf?: string;
  sources: { a: Map<string, string[]>; b: Map<string, string[]> };
  partial: string | null;
  alphaPct: number;
  onAlpha: (next: number) => void;
}) {
  const countryMaps = countries.status === "ready" ? countries.data : null;
  const profile = useMemo(
    () =>
      buildCompareProfile({
        overlap,
        entriesA,
        entriesB,
        fundsA,
        fundsB,
        countries: countryMaps,
        sizes,
        provider,
        asOf,
      }),
    [overlap, entriesA, entriesB, fundsA, fundsB, countryMaps, sizes, provider, asOf],
  );
  const blend = useMemo(
    () =>
      computeBlend({
        alphaPct,
        overlap,
        entriesA,
        entriesB,
        fundsA,
        fundsB,
        profile,
        sizes,
      }),
    [alphaPct, overlap, entriesA, entriesB, fundsA, fundsB, profile, sizes],
  );
  const { a, b } = profile;

  return (
    <div className="stack stack--loose">
      <Answer profile={profile} partial={partial} />
      <Differences profile={profile} />

      <div className={styles.pair}>
        {countries.status === "ready" ? (
          <MarketsPanel profile={profile} provider={provider} onProvider={onProvider} />
        ) : countries.status === "error" ? (
          <Notice
            tone="quiet"
            title="The market split is not shown."
            body="The release's company domiciles could not be loaded. The overlap above does not depend on them."
          />
        ) : (
          <p className="small muted">Loading the company domiciles…</p>
        )}
        <SizePanel profile={profile} />
      </div>

      <FootprintPanel profile={profile} blend={blend} />
      <BlendLab profile={profile} blend={blend} onAlpha={onAlpha} />
      <OverlapAnatomy profile={profile} />
      <StructuralScorecard profile={profile} blend={blend} />

      <details className={`panel ${styles.holdingsPanel}`}>
        <summary>
          Inspect company-by-company holdings ({formatCount(profile.sharedCount)} shared ·{" "}
          {formatCount(profile.onlyACount)} only in A · {formatCount(profile.onlyBCount)}{" "}
          only in B)
        </summary>
        <div className={styles.disclosureBody}>
          <p className="small muted">
            A is {a.label}; B is {b.label}.
          </p>
          <OverlapTabs overlap={overlap} sources={sources} />
        </div>
      </details>
    </div>
  );
}
