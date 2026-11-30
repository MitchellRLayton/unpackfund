"use client";

/**
 * Loading state for the pointer and the funds it names.
 *
 * Four states, never two: `loading`, `error`, `empty`, and `ready`. A failed load
 * keeps the documents already in memory, because replacing a ledger with an error
 * page loses the user's portfolio for a transient network blip
 * (`static-xray-frontend` §5).
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import {
  DataError,
  loadBenchmark,
  loadCatalogue,
  loadCompany,
  loadCompanyCountries,
  loadCompanyIndex,
  loadCompanySizes,
  loadFund,
  loadRelease,
  loadTickers,
} from "./data";
import type {
  BenchmarkRollup,
  Catalogue,
  CompanyCountryMaps,
  CompanyIndex,
  CompanyShard,
  CompanySizes,
  FundDocument,
  ReleaseDescriptor,
} from "./types";

export type LoadState<T> =
  | { status: "loading"; data: null; error: null }
  | { status: "ready"; data: T; error: null }
  | {
      status: "error";
      data: null;
      error: { message: string; detail: string; kind: string };
    };

function toError(error: unknown): { message: string; detail: string; kind: string } {
  if (error instanceof DataError) {
    return { message: error.message, detail: error.detail, kind: error.kind };
  }
  return {
    message: "Something went wrong reading the release.",
    detail: error instanceof Error ? error.message : String(error),
    kind: "unknown",
  };
}

/**
 * The pointer, and nothing else: 810 bytes gzipped for the whole universe.
 *
 * Day 4 loaded the manifest here — 417 KB gzipped, 8,533 file entries — because the
 * ticker list lived in it. The ticker list is now its own object (`useTickers`), so
 * the ledger's critical path is the pointer, one hash shard, and the funds it shows.
 */
/**
 * The release this page has already loaded, for chrome that must not fetch one.
 *
 * The sidebar's footer prints the release id and date. It must not *cause* a load:
 * the pointer is small, but a shell that fetches on every page turns a static site
 * into one that talks to the data host on `/methodology/`. So the shell reads what
 * some other component already fetched, and prints nothing until there is one.
 *
 * `useRelease` publishes here on success. A page that loads no release — the
 * reading pages — shows no badge rather than a stale or invented one, which is the
 * operator's decision (2026-11-17): bake it into the generated fund pages, which
 * are rebuilt with each release, and read it at runtime everywhere else.
 */
let knownRelease: ReleaseDescriptor | null = null;
const knownListeners = new Set<() => void>();

function publishRelease(release: ReleaseDescriptor): void {
  knownRelease = release;
  for (const listener of knownListeners) listener();
}

function subscribeKnown(listener: () => void): () => void {
  knownListeners.add(listener);
  return () => {
    knownListeners.delete(listener);
  };
}

function getKnown(): ReleaseDescriptor | null {
  return knownRelease;
}

function getKnownServer(): ReleaseDescriptor | null {
  return null;
}

export function useKnownRelease(): ReleaseDescriptor | null {
  return useSyncExternalStore(subscribeKnown, getKnown, getKnownServer);
}

export function useRelease(enabled = true, attempt = 0): LoadState<ReleaseDescriptor> {
  const key = enabled ? String(attempt) : null;
  const [answer, setAnswer] = useState<{
    key: string;
    state: LoadState<ReleaseDescriptor>;
  } | null>(null);

  useEffect(() => {
    if (!enabled || !key) return;
    let cancelled = false;
    loadRelease()
      .then((release) => {
        if (cancelled) return;
        publishRelease(release);
        setAnswer({ key, state: { status: "ready", data: release, error: null } });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setAnswer({ key, state: { status: "error", data: null, error: toError(error) } });
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, key]);

  if (!key || answer?.key !== key) {
    return { status: "loading", data: null, error: null };
  }
  return answer.state;
}

/**
 * Every published ticker, for the builder to validate against.
 *
 * 22.9 KB gzipped for 8,531 funds, and only the builder needs it: a ledger for a
 * portfolio the visitor already has does not care what else the release publishes.
 */
export function useTickers(
  release: ReleaseDescriptor | null,
  attempt = 0,
): LoadState<string[]> {
  const key = release ? `${release.as_of}:${attempt}` : null;
  const [answer, setAnswer] = useState<{
    key: string;
    state: LoadState<string[]>;
  } | null>(null);

  useEffect(() => {
    if (!release || !key) return;
    let cancelled = false;
    loadTickers(release)
      .then((tickers) => {
        if (cancelled) return;
        setAnswer({ key, state: { status: "ready", data: tickers, error: null } });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setAnswer({ key, state: { status: "error", data: null, error: toError(error) } });
      });
    return () => {
      cancelled = true;
    };
  }, [release, key]);

  if (!key || answer?.key !== key) {
    return { status: "loading", data: null, error: null };
  }
  return answer.state;
}

export interface FundsState {
  funds: FundDocument[];
  /** Tickers still loading, so the UI can name them rather than say "loading". */
  pending: string[];
  error: { message: string; detail: string } | null;
}

const RETRY_DELAY_MS = 400;

/**
 * A network failure is usually transient — a reset connection, a dropped
 * HTTP/2 stream — so it is retried once before the user is told anything.
 *
 * One cold load during the day-3 browser run failed this way and the failure was
 * remembered, which made a momentary glitch look permanent. Only `network` is
 * retried: a bad hash, a 404, or schema mismatch is a real answer and retrying it
 * would just delay the truth.
 */
async function loadWithRetry(
  release: ReleaseDescriptor,
  ticker: string,
): Promise<FundDocument> {
  try {
    return await loadFund(release, ticker);
  } catch (error) {
    if (error instanceof DataError && error.kind === "network") {
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      return loadFund(release, ticker);
    }
    throw error;
  }
}

/**
 * Load the funds for a ticker list, keeping every document already fetched.
 *
 * Documents are kept in a map keyed by ticker and the visible list is derived
 * from it at render time, so removing a fund and adding it back is instant and
 * adding a sixth does not blank the five on screen.
 *
 * Two guards, both learned from the day-3 browser run:
 * - `loadedRef` mirrors the state so the effect can test what is already present
 *   without depending on state it would then re-trigger on. Without it the effect
 *   re-ran while the first five requests were still in flight and fetched every
 *   fund twice — 312 KB instead of 156 KB, invisible except in resource timing.
 * - `inflight` stops a second request for a ticker whose first request is still
 *   open, which is the case that produced the duplicate.
 */
export function useFunds(
  manifest: ReleaseDescriptor | null,
  tickers: string[],
  attempt = 0,
): FundsState {
  const [loaded, setLoaded] = useState<Record<string, FundDocument>>({});
  // Keyed by the ticker list + attempt: a failure belongs to the portfolio and attempt
  // that asked for it and clears cleanly when retrying.
  const [failure, setFailure] = useState<{
    key: string;
    attempt: number;
    message: string;
    detail: string;
  } | null>(null);
  const loadedRef = useRef<Record<string, FundDocument>>({});
  const inflight = useRef(new Set<string>());
  const key = tickers.join(",");

  useEffect(() => {
    if (!manifest) return;
    const wanted = key === "" ? [] : key.split(",");
    for (const ticker of wanted) {
      if (loadedRef.current[ticker] || inflight.current.has(ticker)) continue;
      inflight.current.add(ticker);
      loadWithRetry(manifest, ticker)
        .then((fund) => {
          inflight.current.delete(ticker);
          loadedRef.current = { ...loadedRef.current, [ticker]: fund };
          setLoaded((previous) =>
            previous[ticker] ? previous : { ...previous, [ticker]: fund },
          );
        })
        .catch((problem: unknown) => {
          inflight.current.delete(ticker);
          setFailure({ key, attempt, ...toError(problem) });
        });
    }
  }, [manifest, key, attempt]);

  const funds = useMemo(
    () =>
      (key === "" ? [] : key.split(","))
        .map((ticker) => loaded[ticker])
        .filter((fund): fund is FundDocument => Boolean(fund)),
    [key, loaded],
  );

  const pending = useMemo(
    () => (key === "" ? [] : key.split(",")).filter((ticker) => !loaded[ticker]),
    [key, loaded],
  );

  return {
    funds,
    pending,
    error:
      failure && failure.key === key && failure.attempt === attempt
        ? { message: failure.message, detail: failure.detail }
        : null,
  };
}

/**
 * The catalogue, loaded on demand.
 *
 * 8,531 names are 470 KB raw; a visitor reading their ledger does not need them,
 * so only the search surfaces ask for this and nothing waits on it.
 */
export function useCatalogue(
  release: ReleaseDescriptor | null,
  attempt = 0,
): LoadState<Catalogue> {
  const key = release ? `${release.as_of}:${attempt}` : null;
  const [answer, setAnswer] = useState<{
    key: string;
    state: LoadState<Catalogue>;
  } | null>(null);

  useEffect(() => {
    if (!release || !key) return;
    let cancelled = false;
    loadCatalogue(release)
      .then((catalogue) => {
        if (cancelled) return;
        setAnswer({ key, state: { status: "ready", data: catalogue, error: null } });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setAnswer({ key, state: { status: "error", data: null, error: toError(error) } });
      });
    return () => {
      cancelled = true;
    };
  }, [release, key]);

  if (!key || answer?.key !== key) {
    return { status: "loading", data: null, error: null };
  }
  return answer.state;
}

/** The company search index: every company in the release, by name and ticker. */
/**
 * The compact benchmark for `ticker`, or `null` when the release pre-rolled none.
 *
 * `null` is a state, not a failure: an older release has no `benchmarks/` family, and
 * the page then reads the benchmark's fund document the way it did before the compact
 * object existed. That dual read is what lets this bundle ship ahead of a release
 * (`data-contract-and-release` §8) without ever showing an empty column.
 */
export function useBenchmark(
  release: ReleaseDescriptor | null,
  ticker: string | null,
): LoadState<BenchmarkRollup | null> {
  // The answer is stored *with the key it answers*, and the returned state is derived
  // from whether that key is still the current one. The obvious version — setState to
  // "loading" at the top of the effect — fires a cascading render on every fetch and
  // is what `react-hooks/set-state-in-effect` exists to catch. Deriving makes the
  // loading state free: a new key simply does not match the stored answer yet.
  const key = release && ticker ? `${release.as_of}:${ticker}` : null;
  const [answer, setAnswer] = useState<{
    key: string;
    state: LoadState<BenchmarkRollup | null>;
  } | null>(null);

  useEffect(() => {
    if (!release || !ticker || !key) return;
    let cancelled = false;
    loadBenchmark(release, ticker)
      .then((document) => {
        if (cancelled) return;
        setAnswer({ key, state: { status: "ready", data: document, error: null } });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setAnswer({ key, state: { status: "error", data: null, error: toError(error) } });
      });
    return () => {
      cancelled = true;
    };
  }, [release, ticker, key]);

  if (!key || answer?.key !== key) {
    return { status: "loading", data: null, error: null };
  }
  return answer.state;
}

/**
 * The company→country map: `{}` when the release publishes none, or the published map.
 *
 * Independent of both other channels the ledger reads: a release may carry a benchmark
 * and no countries, countries and no benchmark, both, or neither, and each degrades on
 * its own. Nothing waits on this object — a country tag is additive, so a late map must
 * not hold the table hostage the way a permanently-pending ticker once did. A failure is
 * a fourth state, not a crash: with `data: null` the ledger simply shows no tag, which is
 * the same thing it shows for a release that answers nothing, and never a guess.
 */
export function useCountries(
  release: ReleaseDescriptor | null,
  attempt = 0,
): LoadState<CompanyCountryMaps> {
  const key = release ? `${release.as_of}:${attempt}` : null;
  const [answer, setAnswer] = useState<{
    key: string;
    state: LoadState<CompanyCountryMaps>;
  } | null>(null);

  useEffect(() => {
    if (!release || !key) return;
    let cancelled = false;
    loadCompanyCountries(release)
      .then((countries) => {
        if (cancelled) return;
        setAnswer({ key, state: { status: "ready", data: countries, error: null } });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setAnswer({ key, state: { status: "error", data: null, error: toError(error) } });
      });
    return () => {
      cancelled = true;
    };
  }, [release, key]);

  if (!key || answer?.key !== key) {
    return { status: "loading", data: null, error: null };
  }
  return answer.state;
}

export function useCompanyIndex(
  release: ReleaseDescriptor | null,
  attempt = 0,
): LoadState<CompanyIndex> {
  const key = release ? `${release.as_of}:${attempt}` : null;
  const [answer, setAnswer] = useState<{
    key: string;
    state: LoadState<CompanyIndex>;
  } | null>(null);

  useEffect(() => {
    if (!release || !key) return;
    let cancelled = false;
    loadCompanyIndex(release)
      .then((index) => {
        if (cancelled) return;
        setAnswer({ key, state: { status: "ready", data: index, error: null } });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setAnswer({ key, state: { status: "error", data: null, error: toError(error) } });
      });
    return () => {
      cancelled = true;
    };
  }, [release, key]);

  if (!key || answer?.key !== key) {
    return { status: "loading", data: null, error: null };
  }
  return answer.state;
}

export function useCompanySizes(
  release: ReleaseDescriptor | null,
  attempt = 0,
): LoadState<CompanySizes | null> {
  const key = release ? `${release.as_of}:${attempt}` : null;
  const [answer, setAnswer] = useState<{
    key: string;
    state: LoadState<CompanySizes | null>;
  } | null>(null);

  useEffect(() => {
    if (!release || !key) return;
    let cancelled = false;
    loadCompanySizes(release)
      .then((sizes) => {
        if (cancelled) return;
        setAnswer({ key, state: { status: "ready", data: sizes, error: null } });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setAnswer({ key, state: { status: "error", data: null, error: toError(error) } });
      });
    return () => {
      cancelled = true;
    };
  }, [release, key]);

  if (!key || answer?.key !== key) {
    return { status: "loading", data: null, error: null };
  }
  return answer.state;
}

/**
 * One company's holders, fetched when a drawer opens.
 *
 * Keyed by `company_id` and kept once loaded: opening the same drawer twice should
 * not re-fetch, and a slow answer for a previous company must not paint the current
 * one — which is why the response is dropped unless its id is still the wanted one.
 */
export function useCompany(
  release: ReleaseDescriptor | null,
  companyId: string | null,
): LoadState<CompanyShard> {
  const [state, setState] = useState<LoadState<CompanyShard>>({
    status: "loading",
    data: null,
    error: null,
  });
  const cache = useRef(new Map<string, CompanyShard>());

  useEffect(() => {
    if (!release || !companyId) return;
    const cached = cache.current.get(companyId);
    if (cached) {
      setState({ status: "ready", data: cached, error: null });
      return;
    }
    let cancelled = false;
    setState({ status: "loading", data: null, error: null });
    loadCompany(release, companyId)
      .then((shard) => {
        cache.current.set(companyId, shard);
        if (cancelled) return;
        setState({ status: "ready", data: shard, error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({ status: "error", data: null, error: toError(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [release, companyId]);

  return state;
}
