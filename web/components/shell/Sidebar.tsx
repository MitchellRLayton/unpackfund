"use client";

/**
 * The site's navigation, as a sidebar.
 *
 * One element serves three layouts — expanded column, icon rail, off-canvas drawer —
 * because two elements would mean two `<nav>` landmarks with the same name and a
 * screen reader reading the menu twice. The layout is CSS; this component only says
 * what is in the menu and which entry is current.
 *
 * The drawer is a **native popover**: `popover` here, `popovertarget` on the top
 * bar's menu button. Escape and an outside click close it with no JavaScript, which
 * is the only way it can work on the 9,016 generated fund pages — they ship no React
 * at all, and the same markup is emitted by `pipeline/pipeline/fund_pages.py`.
 *
 * The release badge reads what the page has already loaded (`useKnownRelease`) and
 * prints nothing when nothing has been loaded. It must not cause a fetch: a shell
 * that fetched the pointer on every page would turn a static site into one that
 * talks to the data host on `/methodology/`.
 */

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSyncExternalStore } from "react";

import { encodeComparison, encodePortfolio, fundWeights } from "@/lib/fragment";
import {
  getServerSnapshot,
  getSnapshot,
  subscribe,
  type FragmentSnapshot,
} from "@/lib/fragment-store";
import { NAV, matches, type NavItem } from "@/lib/nav";
import { useKnownRelease } from "@/lib/use-release";
import { encodeView } from "@/lib/view-fragment";

import { BrandMark } from "./BrandMark";
import { Icon } from "./Icon";
import { SearchPalette } from "./SearchPalette";

/** Chevrons for the fold button: pointing left folds the column, pointing right opens it. */
const FOLD_ICON = {
  collapse: "M14.5 6.5 9 12l5.5 5.5",
  expand: "M9.5 6.5 15 12l-5.5 5.5",
};

/** A cross-page fragment link must preserve the portfolio the visitor already has. */
function atOwnPage(item: NavItem, pathname: string | null): boolean {
  if (!pathname) return false;
  const path =
    pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const href =
    item.href.length > 1 && item.href.endsWith("/") ? item.href.slice(0, -1) : item.href;
  return path === href;
}

function hrefFor(
  item: NavItem,
  snapshot: FragmentSnapshot,
  pathname: string | null,
): string {
  if (!snapshot.ready || snapshot.portfolio.entries.length === 0) return item.href;
  if (item.id === "compare" && !atOwnPage(item, pathname)) {
    const funds = fundWeights(snapshot.portfolio);
    return funds.length > 0 ? `/compare/#${encodeComparison(funds, [])}` : item.href;
  }
  if (item.id === "portfolio" && !atOwnPage(item, pathname)) {
    return `/#${encodeView({ portfolio: snapshot.portfolio, lens: snapshot.lens })}`;
  }
  if (item.id === "companies" && !atOwnPage(item, pathname)) {
    return `/c/#${encodePortfolio(snapshot.portfolio)}`;
  }
  return item.href;
}

export function Sidebar({
  collapsed = false,
  onToggle,
}: {
  /** Folded to the icon rail by the visitor (wide screens only; see `lib/nav-collapse`). */
  collapsed?: boolean;
  onToggle?: () => void;
}) {
  const pathname = usePathname();
  const release = useKnownRelease();
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  return (
    <aside className="app-sidebar" id="app-nav" popover="auto" aria-label="Site">
      <div className="app-sidebar__head">
        <Link className="app-sidebar__brand" href="/" aria-label="UnpackFund">
          <BrandMark className="app-sidebar__brand-icon" />
          <span className="app-sidebar__brand-full">UnpackFund</span>
        </Link>
        {onToggle ? (
          <button
            type="button"
            className="app-sidebar__fold"
            onClick={onToggle}
            aria-controls="app-nav"
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          >
            <Icon d={collapsed ? FOLD_ICON.expand : FOLD_ICON.collapse} />
          </button>
        ) : null}
        <button
          type="button"
          className="app-sidebar__close"
          popoverTarget="app-nav"
          popoverTargetAction="hide"
          aria-label="Close menu"
        >
          <Icon d={NAV.chrome.close} />
        </button>
      </div>

      <div className="app-sidebar__search">
        <SearchPalette />
      </div>

      <nav className="app-nav" aria-label="Sections">
        {NAV.groups.map((group) => (
          <div className="app-nav__group" key={group.id}>
            <p className="app-nav__label">{group.label}</p>
            <ul>
              {group.items.map((item) => {
                const href = hrefFor(item, snapshot, pathname);
                const current = matches(item, pathname) ? "page" : undefined;
                // The rail hides the text with `display: none`, which also drops it
                // from the accessibility tree; the label keeps the link named.
                const label = item.label;
                const title = collapsed ? item.label : undefined;
                const content = (
                  <>
                    {item.icon ? <Icon d={item.icon} className="app-nav__icon" /> : null}
                    <span className="app-nav__text">{item.label}</span>
                  </>
                );
                return (
                  <li key={item.id}>
                    {href.includes("#") ? (
                      <a
                        className="app-nav__link"
                        href={href}
                        aria-current={current}
                        aria-label={label}
                        title={title}
                      >
                        {content}
                      </a>
                    ) : (
                      <Link
                        className="app-nav__link"
                        href={href}
                        aria-current={current}
                        aria-label={label}
                        title={title}
                      >
                        {content}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="app-sidebar__foot">
        {release ? (
          <p className="app-sidebar__release">
            Release <span className="app-sidebar__release-id">{release.as_of}</span>
          </p>
        ) : null}
        <nav className="app-nav app-nav--legal" aria-label="About and legal">
          <ul>
            {NAV.footer.map((item) => (
              <li key={item.id}>
                <Link
                  href={item.href}
                  aria-current={matches(item, pathname) ? "page" : undefined}
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </aside>
  );
}
