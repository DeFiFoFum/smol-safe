import { type PublicClient, createPublicClient, custom, http } from "viem";

import { chainConfig } from "../chains";
import { SqliteRepository } from "./sqlite";
import type { Repository } from "./repository";

/** Server RPC: RPC_URL_<chainId> if set, else the chain's public keyless RPC. Never sent to the browser. */
export function serverRpcUrl(chainId: number): string {
  return process.env[`RPC_URL_${chainId}`] || chainConfig(chainId).chain.rpcUrls.default.http[0];
}

/** At most `max` calls run at once; the others wait in order. */
export function semaphore(max: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async <T,>(fn: () => Promise<T>): Promise<T> => {
    while (active >= max) await new Promise<void>((r) => queue.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

/** All server RPC requests share this bound, so no request pattern can flood the RPC. */
const rpcSlot = semaphore(Number(process.env.RPC_MAX_CONCURRENCY) || 8);

const clients = new Map<number, PublicClient>();

export function serverClient(chainId: number): PublicClient {
  let c = clients.get(chainId);
  if (!c) {
    const chain = chainConfig(chainId).chain;
    const inner = http(serverRpcUrl(chainId), { timeout: 20_000, retryCount: 2 })({ chain });
    c = createPublicClient({ chain, transport: custom({ request: (args) => rpcSlot(() => inner.request(args)) }) });
    clients.set(chainId, c);
  }
  return c;
}

let repo: Repository | null = null;

export function repository(): Repository {
  if (!repo) repo = new SqliteRepository(process.env.DB_PATH || "./data/smol-safe.sqlite");
  return repo;
}
