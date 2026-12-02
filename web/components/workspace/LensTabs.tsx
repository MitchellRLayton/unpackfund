"use client";

/**
 * The lens strip: five tabs that are also the portfolio's five headline numbers.
 *
 * This replaces the "What you own" card and the plain tab row with one control. The card
 * said what the portfolio owns; the tabs said which table you were looking at; both were
 * about the same five things, and the card sat between the reader and the tabs. Now each
 * tab carries its own number, so the answer and the way to the detail are the same
 * object.
 *
 * **One component, two densities.** The full strip lives at the top of the results
 * column. When it scrolls out of view, a compact text-only copy appears inside the top
 * bar — same `LENS_TABS`, same `model.lens`, same `setLens`. There is no second tab
 * implementation and no second source of truth: `aria-selected` on both reads the one
 * lens in the URL fragment.
 *
 * **Only one of the two is ever in the accessibility tree.** The full strip is
 * `aria-hidden` and `inert` while docked, and the docked copy is `aria-hidden` and
 * `inert` while the full strip is in view, so a keyboard user never meets two tab
 * sequences. The panel's `aria-labelledby` follows whichever one is live.
 *
 * **Docking adds no height.** The docked copy renders into a slot that already exists
 * inside the top bar, whose height is `--topbar-h` whether or not anything is in it. The
 * holdings pane's sticky top reads the same variable, so nothing below moves.
 *
 * The open lens is *not* React state. It lives in the URL fragment, because the address
 * bar is the only place this app is allowed to remember anything. `model.setLens` writes
 * the fragment; the store re-renders; `model.lens` reads it back. There is deliberately
 * no `useEffect` copying one into the other.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { CompaniesLens } from "@/components/lenses/CompaniesLens";
import { FundsLens } from "@/components/lenses/FundsLens";
import { MarketsLens } from "@/components/lenses/MarketsLens";
import { OverlapLens } from "@/components/lenses/OverlapLens";
import { QualityLens } from "@/components/lenses/QualityLens";
import { useTopbarSlot } from "@/components/shell/use-topbar-slot";
import type { WorkspaceModel } from "@/lib/use-workspace";
import type { Lens } from "@/lib/view-fragment";

import { useWorkspaceActions } from "./actions";
import { InfoTip } from "@/components/feedback/InfoTip";
import { NotesStrip } from "./NotesStrip";
import { scrollBelowTopBar } from "./scroll";
import type { LensMetric } from "./metrics";
import { LENS_TABS } from "./types";
import styles from "./Workspace.module.css";

/** The panel's id. Stable, so every tab's `aria-controls` names an element that exists. */
const PANEL_ID = "lens-panel";
/** The explanation a disabled strip points at. */
const DISABLED_NOTE_ID = "lens-disabled-note";

/** The tooltip on a tab while the strip is inert (P-E-08). */
const DISABLED_TIP = "Add a holding to open this lens";
/** The two densities' ids. Only one is ever in the accessibility tree, and a test needs
 * a way to say which it is looking at without relying on document order. */
const STRIP_ID = "lens-strip";
const DOCK_ID = "lens-dock";

function renderLens(model: WorkspaceModel) {
  switch (model.lens) {
    case "markets":
      return <MarketsLens model={model} />;
    case "funds":
      return <FundsLens model={model} />;
    case "overlap":
      return <OverlapLens model={model} />;
    case "quality":
      return <QualityLens model={model} />;
    case "companies":
    default:
      return <CompaniesLens model={model} />;
  }
}

export function LensTabs({
  model,
  metrics,
  disabled = false,
}: {
  model: WorkspaceModel;
  metrics: LensMetric[];
  /** True when there is no portfolio: the tabs are inert and say why. */
  disabled?: boolean;
}) {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [docked, setDocked] = useState(false);
  /**
   * The Markets tooltip. It lives on the strip's wrapper and clamps its left offset to
   * the strip's width so it stays inside narrow viewports.
   */
  const [tip, setTip] = useState<{ left: number; text: string } | null>(null);
  const slot = useTopbarSlot();
  const actions = useWorkspaceActions(model);

  const byId = useMemo(
    () => new Map(metrics.map((metric) => [metric.id, metric])),
    [metrics],
  );

  const showTip = useCallback((target: HTMLElement, text: string) => {
    const wrapWidth = stripRef.current?.clientWidth ?? 0;
    const maxLeft = wrapWidth > 0 ? Math.max(0, wrapWidth - 260) : target.offsetLeft;
    setTip({ left: Math.min(target.offsetLeft, maxLeft), text });
  }, []);

  /**
   * Dock when the strip has gone under the top bar.
   *
   * `threshold: 0` is the crossing; the negative top `rootMargin` is the top bar's own
   * height, so the strip docks when it disappears *behind the bar* rather than when it
   * leaves the viewport — otherwise there is a band of scroll where the tabs are hidden
   * and the docked copy has not appeared yet.
   */
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || typeof IntersectionObserver === "undefined") return;
    const bar = document.querySelector(".app-topbar");
    const barHeight = bar ? Math.round(bar.getBoundingClientRect().height) : 0;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setDocked(!entry.isIntersecting && entry.boundingClientRect.top < 0);
      },
      { threshold: 0, rootMargin: `-${barHeight}px 0px 0px 0px` },
    );
    observer.observe(strip);
    return () => observer.disconnect();
  }, []);

  /**
   * A docked tab switches the lens and puts the reader at the top of the new panel.
   *
   * Without the scroll, a reader who is 1,500 px down and clicks "Overlap" lands in the
   * middle of a table they have never seen. The offset is the top bar's height, so the
   * panel's first line sits just under the bar rather than behind it.
   */
  const selectDocked = useCallback(
    (id: Lens) => {
      model.setLens(id);
      const panel = panelRef.current;
      if (panel) scrollBelowTopBar(panel);
    },
    [model],
  );

  /**
   * Arrow keys, Home and End, in whichever density has focus.
   *
   * The buttons are found through the event's own target — a tab's parent is its
   * tablist — rather than a map of refs. A ref map would be read during render, which
   * the React Compiler rejects, and the DOM already knows the answer.
   */
  const move = (index: number) => {
    return (event: React.KeyboardEvent<HTMLButtonElement>) => {
      const last = LENS_TABS.length - 1;
      let next: number | null = null;
      if (event.key === "ArrowRight") next = index === last ? 0 : index + 1;
      else if (event.key === "ArrowLeft") next = index === 0 ? last : index - 1;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = last;
      if (next === null) return;
      event.preventDefault();
      const tab = LENS_TABS[next];
      if (!tab) return;
      model.setLens(tab.id);
      const buttons =
        event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
          '[role="tab"]',
        );
      buttons?.[next]?.focus();
    };
  };

  const dock =
    slot === null
      ? null
      : createPortal(
          <div
            id={DOCK_ID}
            className={styles.dock}
            data-docked={docked ? "true" : "false"}
            aria-hidden={docked ? undefined : true}
            inert={docked ? undefined : true}
          >
            <div
              className={styles.dockTabs}
              role="tablist"
              aria-label="Lenses"
              aria-describedby={disabled ? DISABLED_NOTE_ID : undefined}
            >
              {LENS_TABS.map((tab, index) => {
                const metric = byId.get(tab.id);
                const selected = tab.id === model.lens;
                return (
                  <button
                    key={tab.id}
                    title={disabled ? DISABLED_TIP : undefined}
                    type="button"
                    role="tab"
                    id={`lens-tab-dock-${tab.id}`}
                    className={styles.dockTab}
                    aria-selected={selected}
                    aria-controls={PANEL_ID}
                    tabIndex={selected ? 0 : -1}
                    disabled={disabled}
                    onClick={() => selectDocked(tab.id)}
                    onKeyDown={move(index)}
                  >
                    <span className={styles.dockLabel}>{tab.label}</span>
                    {selected && (metric?.dockValue ?? metric?.value) ? (
                      <span className={styles.dockValue}>
                        {" "}
                        {metric?.dockValue ?? metric?.value}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            <div className={styles.dockActions}>
              {/* P-E-13: the privacy paragraph that used to sit under the bottom action
               * row is this tooltip, and the copy status carries the same sentence, so a
               * reader who shares a portfolio learns where it lives at the moment it
               * matters rather than in a paragraph they scrolled past. */}
              <span className={styles.actionWithTip}>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => void actions.copy()}
                >
                  Share
                </button>
                <InfoTip label="Share">
                  Your portfolio lives only in this link. Nothing is saved.
                </InfoTip>
              </span>
              <span role="status" className="small muted">
                {actions.copied
                  ? "Link copied. Your portfolio lives only in this link."
                  : ""}
              </span>
              {/* P-E-12: the fourth action, between Share and the two the bottom row
               * also had. The href is the same builder the deleted link used. */}
              <a className="btn btn--sm" href={actions.compareHref}>
                Compare
              </a>
              <span className={styles.actionWithTip}>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={actions.exportCsv}
                  disabled={model.ledger === null}
                >
                  Export CSV
                </button>
                <InfoTip label="Export CSV">
                  All your companies, with what each fund contributes.
                </InfoTip>
              </span>
              <button type="button" className="btn btn--sm" onClick={actions.print}>
                Print
              </button>
            </div>
          </div>,
          slot,
        );

  return (
    <section className="stack">
      <div className={styles.stripWrap}>
        <div
          ref={stripRef}
          id={STRIP_ID}
          className={styles.strip}
          role="tablist"
          aria-label="Lenses"
          aria-describedby={disabled ? DISABLED_NOTE_ID : undefined}
          aria-hidden={docked ? true : undefined}
          inert={docked ? true : undefined}
        >
          {LENS_TABS.map((tab, index) => {
            const metric = byId.get(tab.id);
            const selected = tab.id === model.lens;
            return (
              <button
                key={tab.id}
                title={disabled ? DISABLED_TIP : undefined}
                type="button"
                role="tab"
                id={`lens-tab-${tab.id}`}
                className={styles.stripTab}
                aria-selected={selected}
                aria-controls={PANEL_ID}
                tabIndex={selected ? 0 : -1}
                disabled={disabled}
                onClick={() => model.setLens(tab.id)}
                onKeyDown={move(index)}
                onMouseEnter={(event) => {
                  if (metric?.tip) {
                    showTip(event.currentTarget, metric.tip);
                  }
                }}
                onMouseLeave={() => setTip(null)}
                onFocus={(event) => {
                  if (metric?.tip) {
                    showTip(event.currentTarget, metric.tip);
                  }
                }}
                onBlur={() => setTip(null)}
              >
                <span className={styles.stripLabel}>
                  {metric?.dot ? (
                    <span
                      className={styles.dot}
                      data-band={metric.dot.band}
                      aria-hidden="true"
                    />
                  ) : null}
                  {tab.label}
                  {metric?.dot ? (
                    <span className="visually-hidden"> ({metric.dot.text})</span>
                  ) : null}
                </span>
                <span className={styles.stripValue}>
                  {metric?.bar ? (
                    // Three segments, widths exactly the shares. The numbers are in the
                    // sub-label and the accessible name, so the bar is decoration.
                    <span className={styles.stripBar} aria-hidden="true">
                      <span
                        className={styles.stripBarSeg}
                        data-tier="us"
                        style={{ flexGrow: metric.bar.us, flexBasis: 0 }}
                      />
                      <span
                        className={styles.stripBarSeg}
                        data-tier="dm"
                        style={{ flexGrow: metric.bar.dm, flexBasis: 0 }}
                      />
                      <span
                        className={styles.stripBarSeg}
                        data-tier="em"
                        style={{ flexGrow: metric.bar.em, flexBasis: 0 }}
                      />
                    </span>
                  ) : (
                    (metric?.value ?? (
                      <span className={styles.skeleton} aria-hidden="true" />
                    ))
                  )}
                </span>
                <span className={styles.stripSub}>
                  {metric?.subCompact ? (
                    <>
                      <span className={styles.subExact}>{metric.sub}</span>
                      <span className={styles.subCompact}>{metric.subCompact}</span>
                    </>
                  ) : (
                    (metric?.sub ?? "")
                  )}
                </span>
              </button>
            );
          })}
        </div>
        {tip ? (
          <span className={styles.tip} style={{ left: tip.left }} aria-hidden="true">
            {tip.text}
          </span>
        ) : null}
      </div>

      {/* Directly under the metric strip, on every lens. Renders nothing when no
       * condition fires. */}
      {/* The Companies lens prints the notes on its own table, under the summary. */}
      {model.lens === "companies" ? null : <NotesStrip model={model} />}

      {/* P-E-08: the sentence is no longer a paragraph under the strip. It is the tabs'
       * description, so a screen reader still hears why they are inert, and each tab
       * carries it as its own tooltip on hover and focus. Hidden, not deleted — the
       * aria-describedby has to resolve to something. */}
      <p id={DISABLED_NOTE_ID} className="visually-hidden">
        Add a holding to open this lens
      </p>

      <div
        ref={panelRef}
        role="tabpanel"
        id={PANEL_ID}
        aria-labelledby={
          docked ? `lens-tab-dock-${model.lens}` : `lens-tab-${model.lens}`
        }
        tabIndex={0}
        className={styles.lensPanel}
        // P-E-09: kept in the DOM so `aria-controls` still resolves, but not rendered
        // as a status message — the empty state above already says everything.
        hidden={disabled}
      >
        {renderLens(model)}
      </div>

      {dock}
    </section>
  );
}
