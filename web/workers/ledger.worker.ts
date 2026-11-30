/**
 * The look-through aggregator, off the main thread.
 *
 * It owns no state between messages: every request carries the whole portfolio,
 * so a worker restart is invisible and two portfolios cannot contaminate each
 * other. `postMessage` is the only output.
 *
 * The scope is typed locally rather than by adding the `webworker` lib to
 * `tsconfig`, because that lib collides with `dom` in a Next project and the
 * collision is noisier than these two methods.
 */

import { buildLedger } from "../lib/aggregate";
import { buildOverlap } from "../lib/overlap";
import type { WorkerRequest, WorkerResponse } from "../lib/ledger-protocol";

interface WorkerScope {
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<WorkerRequest>) => void,
  ): void;
  postMessage(message: WorkerResponse): void;
}

const scope = self as unknown as WorkerScope;

scope.addEventListener("message", (event) => {
  const request = event.data;
  if (!request) return;

  if (request.type === "aggregate") {
    const started = performance.now();
    try {
      const ledger = buildLedger({
        funds: request.funds,
        weights: request.weights,
        direct: request.direct,
        cash: request.cash,
        benchmark: request.benchmark,
        countries: request.countries,
      });
      scope.postMessage({
        type: "result",
        requestId: request.requestId,
        ledger,
        durationMs: performance.now() - started,
      });
    } catch (error) {
      scope.postMessage({
        type: "error",
        requestId: request.requestId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (request.type === "overlap") {
    const started = performance.now();
    try {
      const overlap = buildOverlap({ a: request.a, b: request.b });
      scope.postMessage({
        type: "overlap-result",
        requestId: request.requestId,
        overlap,
        durationMs: Math.round(performance.now() - started),
      });
    } catch (error) {
      scope.postMessage({
        type: "overlap-error",
        requestId: request.requestId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
});
