"use client";

import type { Address } from "viem";

import { chainConfig } from "@/lib/chains";
import type { SafeState } from "@/lib/verify";

export function SafeInfo({ chainId, safe, state, error }: { chainId: number; safe: Address; state: SafeState | null; error: string | null }) {
  return (
    <section className="secure">
      <h2>Safe</h2>
      <div className="grid">
        <span className="muted">Address</span>
        <span className="mono">{safe}</span>
        <span className="muted">Chain</span>
        <span>
          {chainConfig(chainId).chain.name} ({chainId})
        </span>
        {state && (
          <>
            <span className="muted">Version</span>
            <span className={state.version === "1.4.1" ? "" : "error"}>{state.version}</span>
            <span className="muted">Nonce</span>
            <span className="mono">{state.nonce.toString()}</span>
            <span className="muted">Threshold</span>
            <span>
              {state.threshold.toString()} of {state.owners.length}
            </span>
            <span className="muted">Owners</span>
            <span className="mono">
              {state.owners.map((o) => (
                <div key={o}>{o}</div>
              ))}
            </span>
            <span className="muted">Read at block</span>
            <span className="mono">{state.block.toString()}</span>
          </>
        )}
      </div>
      {error && <div className="box-red">{error}</div>}
      {!state && !error && <p className="muted">Loading...</p>}
    </section>
  );
}
