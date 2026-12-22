import { AsyncLocalStorage } from "node:async_hooks";

import { HttpError } from "./errors";

/** Most time one API request may use. After it, its queued and new RPC work is dropped. */
export const REQUEST_DEADLINE_MS = 25_000;

const store = new AsyncLocalStorage<{ signal: AbortSignal }>();

/**
 * Runs fn with a signal that aborts when the client goes away or the deadline passes. Server RPC
 * calls made inside fn read the signal: a call that has not started yet is not started.
 */
export async function withDeadline<T>(fn: () => Promise<T>, opts: { request?: Request; ms?: number } = {}): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(new HttpError(503, "request deadline passed")), opts.ms ?? REQUEST_DEADLINE_MS);
  const onClose = () => ctl.abort(new HttpError(499, "client closed the request"));
  const reqSignal = opts.request?.signal;
  if (reqSignal?.aborted) onClose();
  reqSignal?.addEventListener("abort", onClose, { once: true });
  try {
    return await store.run({ signal: ctl.signal }, fn);
  } finally {
    clearTimeout(timer);
    reqSignal?.removeEventListener("abort", onClose);
  }
}

/** The signal of the API request this code runs for, if any. */
export function currentSignal(): AbortSignal | undefined {
  return store.getStore()?.signal;
}

/** Throws the abort reason if the current request was abandoned. */
export function throwIfAbandoned(signal = currentSignal()): void {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new HttpError(503, "request aborted");
}

/** Concurrent calls with the same key share one promise. The entry goes when it settles. */
export function singleFlight<T>() {
  const inflight = new Map<string, Promise<T>>();
  return (key: string, fn: () => Promise<T>): Promise<T> => {
    const hit = inflight.get(key);
    if (hit) return hit;
    const p = fn().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  };
}
