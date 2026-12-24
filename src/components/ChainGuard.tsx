"use client";

import { useEffect, useRef, useState } from "react";

import { shouldAutoSwitch } from "@/lib/autoSwitch";
import { chainConfig } from "@/lib/chains";
import { useWallet } from "./wallet";

/**
 * Switches a connected wallet to the page's chain without a click, adding the chain first if the
 * wallet lacks it. It tries once per page load and connected account. After a rejection or an error it shows
 * a button instead of trying again.
 */
export function ChainGuard({ chainId }: { chainId: number }) {
  const { account, chainId: walletChain, openRequests, switchChain } = useWallet();
  const tried = useRef(new Set<string>());
  const [switching, setSwitching] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const name = chainConfig(chainId).chain.name;
  // One try per account and chain for each page load: a wallet that emits accountsChanged during
  // connect, or answers eth_chainId late, still gets a single try.
  const key = `${account}:${chainId}`;

  const run = (auto: boolean) => {
    setSwitching(true);
    setErr(null);
    switchChain(chainId, { auto })
      .catch((e) => setErr((e as Error).message.split("\n")[0]))
      .finally(() => setSwitching(false));
  };

  useEffect(() => {
    if (!shouldAutoSwitch({ account, walletChain, pageChain: chainId, openRequests, tried: tried.current.has(key) })) return;
    tried.current.add(key);
    run(true);
  }, [account, walletChain, chainId, openRequests, key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!account || walletChain === null || walletChain === chainId) return null;
  return (
    <div className="box-amber row">
      The wallet is on chain {walletChain}, not {name} ({chainId}).
      {switching ? (
        <span className="muted">Switching in the wallet...</span>
      ) : (
        <button onClick={() => run(false)} disabled={openRequests > 0}>
          Switch to {name}
        </button>
      )}
      {err && <span className="error small">{err}</span>}
    </div>
  );
}
