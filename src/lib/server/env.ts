import { type PublicClient, createPublicClient, http } from "viem";

import { chainConfig } from "../chains";
import { SqliteRepository } from "./sqlite";
import type { Repository } from "./repository";

/** Server RPC: RPC_URL_<chainId> if set, else the chain's public keyless RPC. Never sent to the browser. */
export function serverRpcUrl(chainId: number): string {
  return process.env[`RPC_URL_${chainId}`] || chainConfig(chainId).chain.rpcUrls.default.http[0];
}

const clients = new Map<number, PublicClient>();

export function serverClient(chainId: number): PublicClient {
  let c = clients.get(chainId);
  if (!c) {
    c = createPublicClient({ chain: chainConfig(chainId).chain, transport: http(serverRpcUrl(chainId), { timeout: 20_000, retryCount: 2 }) });
    clients.set(chainId, c);
  }
  return c;
}

let repo: Repository | null = null;

export function repository(): Repository {
  if (!repo) repo = new SqliteRepository(process.env.DB_PATH || "./data/smol-safe.sqlite");
  return repo;
}
