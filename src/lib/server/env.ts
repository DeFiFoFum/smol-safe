import { type PublicClient, createPublicClient, custom, http } from "viem";

import { chainConfig } from "../chains";
import { currentSignal, throwIfAbandoned } from "./context";
import { HttpError } from "./errors";
import { SqliteRepository } from "./sqlite";
import type { Repository } from "./repository";

/** Server RPC: RPC_URL_<chainId> if set, else the chain's public keyless RPC. Never sent to the browser. */
export function serverRpcUrl(chainId: number): string {
  return process.env[`RPC_URL_${chainId}`] || chainConfig(chainId).chain.rpcUrls.default.http[0];
}

/**
 * At most `max` calls run at once and at most `maxQueue` wait, in order. A call that finds the
 * queue full fails at once with 503. A waiting call whose signal aborts leaves the queue.
 */
export function semaphore(max: number, maxQueue = Number.POSITIVE_INFINITY) {
  let active = 0;
  const queue: { go: () => void }[] = [];
  const slot = async <T,>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    throwIfAbandoned(signal);
    if (active >= max) {
      if (queue.length >= maxQueue) throw new HttpError(503, "server busy, try again");
      await new Promise<void>((resolve, reject) => {
        const entry = {
          go: () => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          },
        };
        const onAbort = () => {
          const i = queue.indexOf(entry);
          if (i >= 0) queue.splice(i, 1);
          reject(signal!.reason instanceof Error ? signal!.reason : new HttpError(503, "request aborted"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        queue.push(entry);
      });
    }
    active++;
    try {
      throwIfAbandoned(signal);
      return await fn();
    } finally {
      active--;
      queue.shift()?.go();
    }
  };
  slot.queued = () => queue.length;
  return slot;
}

/** All server RPC requests share this bound, so no request pattern can flood the RPC. */
const rpcSlot = semaphore(Number(process.env.RPC_MAX_CONCURRENCY) || 8, Number(process.env.RPC_MAX_QUEUE) || 64);

const clients = new Map<number, PublicClient>();

export function serverClient(chainId: number): PublicClient {
  let c = clients.get(chainId);
  if (!c) {
    const chain = chainConfig(chainId).chain;
    const inner = http(serverRpcUrl(chainId), { timeout: 20_000, retryCount: 2 })({ chain });
    // The request's signal drops queued work of an abandoned request; no retry of a 503 here.
    c = createPublicClient({
      chain,
      transport: custom({ request: (args) => rpcSlot(() => inner.request(args), currentSignal()) }, { retryCount: 0 }),
    });
    clients.set(chainId, c);
  }
  return c;
}

let repo: Repository | null = null;

export function repository(): Repository {
  if (!repo) repo = new SqliteRepository(process.env.DB_PATH || "./data/smol-safe.sqlite");
  return repo;
}
