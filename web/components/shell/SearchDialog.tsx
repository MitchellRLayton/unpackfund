"use client";

/**
 * Search dialog body, loaded lazily on first click or Cmd/Ctrl+K so static
 * reading routes never ship the search logic or release directory hooks up front.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { getSnapshot, sync, writeCompany } from "@/lib/fragment-store";
import { searchAll, type SearchHit } from "@/lib/search";
import {
  useCatalogue,
  useCompanyIndex,
  useKnownRelease,
  useRelease,
} from "@/lib/use-release";
import { encodeView } from "@/lib/view-fragment";

export function SearchDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const router = useRouter();

  const knownRelease = useKnownRelease();
  const fetchedRelease = useRelease(open && knownRelease === null, attempt);
  const releaseData =
    knownRelease ?? (fetchedRelease.status === "ready" ? fetchedRelease.data : null);
  const catalogue = useCatalogue(open ? releaseData : null, attempt);
  const companies = useCompanyIndex(open ? releaseData : null, attempt);
  const error =
    (knownRelease === null ? fetchedRelease.error : null) ??
    catalogue.error ??
    companies.error;

  const hits = useMemo(
    () =>
      searchAll(query, {
        catalogue: catalogue.data,
        companies: companies.data,
      }),
    [query, catalogue.data, companies.data],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      requestAnimationFrame(() => inputRef.current?.focus());
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  function go(hit: SearchHit) {
    onOpenChange(false);
    setQuery("");
    if (hit.kind === "company") {
      const pathname = window.location.pathname;
      if (pathname === "/c" || pathname === "/c/") {
        writeCompany(hit.id, { replace: false });
        return;
      }
      const current = getSnapshot();
      const portfolio = current.portfolio.entries.length > 0 ? current.portfolio : null;
      router.push(`/c/#${encodeView({ portfolio, companyId: hit.id })}`);
      sync();
      return;
    }
    router.push(hit.href);
  }

  function onInputKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(index + 1, Math.max(hits.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter") {
      const hit = hits[active];
      if (hit) {
        event.preventDefault();
        go(hit);
      }
    }
  }

  const loading =
    open &&
    query.trim().length > 0 &&
    (catalogue.status === "loading" || companies.status === "loading");

  return (
    <dialog
      ref={dialogRef}
      className="search-dialog"
      aria-label="Search funds and companies"
      onClose={() => onOpenChange(false)}
      onClick={(event) => {
        if (event.target === dialogRef.current) onOpenChange(false);
      }}
    >
      <div className="search-panel">
        <label className="visually-hidden" htmlFor="site-search">
          Search funds and companies
        </label>
        <input
          id="site-search"
          ref={inputRef}
          className="search-input"
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={hits.length > 0}
          aria-controls="site-search-results"
          aria-activedescendant={
            hits.length > 0 && hits[active] ? `site-search-opt-${active}` : undefined
          }
          autoComplete="off"
          spellCheck={false}
          placeholder="Ticker, fund name, issuer, or company"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onInputKeyDown}
        />
        <div
          id="site-search-results"
          className="search-results"
          role="listbox"
          aria-label="Results"
        >
          {open && error && hits.length === 0 ? (
            <div className="search-error" role="alert">
              <p>{error.message}</p>
              <button
                type="button"
                className="btn btn--quiet btn--sm"
                onClick={() => setAttempt((n) => n + 1)}
              >
                Try again
              </button>
            </div>
          ) : query.trim().length === 0 ? (
            <p className="search-hint">
              Type a ticker like <span className="mono">VTI</span>, a fund name, an
              issuer, or a company.
            </p>
          ) : loading && hits.length === 0 ? (
            <p className="search-hint">Reading the directory…</p>
          ) : hits.length === 0 ? (
            <p className="search-hint">
              Nothing matches “{query.trim()}”. The directory lists every fund and company
              in the current release.
            </p>
          ) : (
            hits.map((hit, index) => (
              <button
                key={`${hit.kind}:${hit.id}`}
                id={`site-search-opt-${index}`}
                type="button"
                role="option"
                aria-selected={index === active}
                className="search-hit"
                onMouseEnter={() => setActive(index)}
                onClick={() => go(hit)}
              >
                <span className="search-hit__kind">
                  {hit.kind === "fund" ? "Fund" : "Company"}
                </span>
                <span className="search-hit__label mono">{hit.label}</span>
                <span className="search-hit__detail">{hit.detail}</span>
              </button>
            ))
          )}
        </div>
        <p className="search-foot">
          <kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> to move ·{" "}
          <kbd className="kbd">Enter</kbd> to open · <kbd className="kbd">Esc</kbd> to
          close
        </p>
      </div>
    </dialog>
  );
}
