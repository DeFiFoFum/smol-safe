"use client";

import { useCallback, useEffect, useState } from "react";
import type { Address } from "viem";

import { type SafeState, readSafeState } from "@/lib/verify";
import { useWallet } from "./wallet";

export function useSafeState(chainId: number, safe: Address) {
  const { publicClient, chainId: walletChain } = useWallet();
  const [state, setState] = useState<SafeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    setError(null);
    readSafeState(publicClient(chainId), safe)
      .then(setState)
      .catch((e) => setError(`could not read the Safe: ${(e as Error).message.split("\n")[0]}`));
  }, [chainId, safe, walletChain]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(reload, [reload]);
  return { state, error, reload };
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  if (r.status === 401) {
    window.location.href = "/login";
    throw new Error("session expired");
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
  return j as T;
}
