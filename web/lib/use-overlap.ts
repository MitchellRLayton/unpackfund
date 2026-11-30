"use client";

/**
 * Overlap computation for `/compare/` — runs in the shared Web Worker when supported,
 * and falls back synchronously on the main thread in environments without `Worker` (such
 * as jsdom tests) or when the worker script fails to load.
 *
 * Uses answer-keyed state instead of clearing state in `useEffect` so switching inputs
 * never triggers synchronous `setState` cascades and stale worker replies are discarded.
 */

import { useEffect, useMemo, useRef, useState } from "react";

import type { OverlapRequest, WorkerResponse } from "./ledger-protocol";
import { buildOverlap, type Overlap, type OverlapSide } from "./overlap";
import type { FundDocument } from "./types";

const fundInstanceIds = new WeakMap<FundDocument, number>();
let nextFundInstanceId = 1;

function fundId(fund: FundDocument): number {
  const existing = fundInstanceIds.get(fund);
  if (existing !== undefined) return existing;
  const assigned = nextFundInstanceId++;
  fundInstanceIds.set(fund, assigned);
  return assigned;
}

export interface OverlapResult {
  overlap: Overlap | null;
  computing: boolean;
  error: string | null;
  mode: "worker" | "main-thread";
  durationMs: number | null;
}

interface OverlapAnswer {
  key: string;
  overlap: Overlap | null;
  error: string | null;
  mode: "worker" | "main-thread";
  durationMs: number | null;
}

function inputKey(sideA: OverlapSide, sideB: OverlapSide): string {
  const sideKey = (side: OverlapSide) =>
    [
      side.funds.map((f) => `${fundId(f)}:${f.ticker}:${f.as_of}`).join(","),
      Object.entries(side.weightsBp)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => `${k}=${v}`)
        .join(","),
    ].join("|");
  return `${sideKey(sideA)}::${sideKey(sideB)}`;
}

export function useOverlap(
  enabled: boolean,
  a: OverlapSide,
  b: OverlapSide,
): OverlapResult {
  const canUseWorker = typeof Worker !== "undefined";
  const key = useMemo(() => (enabled ? inputKey(a, b) : null), [enabled, a, b]);

  // Synchronous fallback when `Worker` is unavailable (SSR / jsdom unit tests).
  const fallback = useMemo<OverlapResult | null>(() => {
    if (!enabled) {
      return {
        overlap: null,
        computing: false,
        error: null,
        mode: canUseWorker ? "worker" : "main-thread",
        durationMs: null,
      };
    }
    if (canUseWorker) return null;
    try {
      const overlap = buildOverlap({ a, b });
      return {
        overlap,
        computing: false,
        error: null,
        mode: "main-thread",
        durationMs: null,
      };
    } catch (error: unknown) {
      return {
        overlap: null,
        computing: false,
        error: error instanceof Error ? error.message : String(error),
        mode: "main-thread",
        durationMs: null,
      };
    }
  }, [enabled, canUseWorker, a, b]);

  const [answer, setAnswer] = useState<OverlapAnswer | null>(null);
  const requestIdRef = useRef(0);
  const workerRef = useRef<Worker | null>(null);

  useEffect(() => {
    if (!enabled || !key || !canUseWorker) return;

    let cancelled = false;
    const requestId = ++requestIdRef.current;

    const runMainThread = () => {
      const started = performance.now();
      try {
        const overlap = buildOverlap({ a, b });
        if (!cancelled && requestId === requestIdRef.current) {
          setAnswer({
            key,
            overlap,
            error: null,
            mode: "main-thread",
            durationMs: Math.round(performance.now() - started),
          });
        }
      } catch (error: unknown) {
        if (!cancelled && requestId === requestIdRef.current) {
          setAnswer({
            key,
            overlap: null,
            error: error instanceof Error ? error.message : String(error),
            mode: "main-thread",
            durationMs: null,
          });
        }
      }
    };

    try {
      if (!workerRef.current) {
        workerRef.current = new Worker("/ledger.worker.js");
      }
      const worker = workerRef.current;

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const response = event.data;
        if (!response || response.requestId !== requestId || cancelled) return;
        if (response.type === "overlap-result") {
          setAnswer({
            key,
            overlap: response.overlap,
            error: null,
            mode: "worker",
            durationMs: response.durationMs,
          });
        } else if (response.type === "overlap-error") {
          setAnswer({
            key,
            overlap: null,
            error: response.message,
            mode: "worker",
            durationMs: null,
          });
        }
      };

      worker.onerror = () => {
        worker.terminate();
        workerRef.current = null;
        runMainThread();
      };

      const request: OverlapRequest = {
        type: "overlap",
        requestId,
        a,
        b,
      };
      worker.postMessage(request);
    } catch {
      runMainThread();
    }

    return () => {
      cancelled = true;
    };
  }, [enabled, key, canUseWorker, a, b]);

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  if (fallback !== null) return fallback;

  if (!key || answer?.key !== key) {
    return {
      overlap: null,
      computing: true,
      error: null,
      mode: "worker",
      durationMs: null,
    };
  }

  return {
    overlap: answer.overlap,
    computing: false,
    error: answer.error,
    mode: answer.mode,
    durationMs: answer.durationMs,
  };
}
