"use client";

import { useEffect, useState } from "react";

import { execCostEstimate, formatTao, gasWarning } from "@/lib/gas";
import { chainRpcClient, useWallet } from "./wallet";

/**
 * The connected wallet's TAO balance on `chainId`, with a warning when it may not cover execution
 * gas. A hint only: it never disables an action. `estimateGas` gives execTransaction gas when the
 * proposal can execute; without it a conservative cost is assumed.
 */
export function GasHint({ chainId, estimateGas }: { chainId: number; estimateGas?: () => Promise<bigint> }) {
  const { account } = useWallet();
  const [info, setInfo] = useState<{ balance: bigint; estimate: bigint } | null>(null);

  useEffect(() => {
    setInfo(null);
    if (!account) return;
    let live = true;
    // The chain's own RPC, never the wallet: a wallet could report any balance or another chain's.
    const pc = chainRpcClient(chainId);
    (async () => {
      const balance = await pc.getBalance({ address: account });
      const gasPrice = await pc.getGasPrice().catch(() => null);
      const gas = estimateGas ? await estimateGas().catch(() => null) : null;
      if (live) setInfo({ balance, estimate: execCostEstimate(gas, gasPrice) });
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, [account, chainId, estimateGas]);

  if (!account) return null;
  const warn = info ? gasWarning(info.balance, info.estimate) : null;
  return (
    <div className={warn ? "box-amber" : "small muted"}>
      The executing wallet pays the gas in TAO. Balance on chain {chainId}: {info ? formatTao(info.balance) : "..."}
      {warn === "empty" && <strong> This wallet has no TAO for gas.</strong>}
      {warn === "low" && <strong> This may not cover the gas (about {formatTao(info!.estimate)}).</strong>}
    </div>
  );
}
