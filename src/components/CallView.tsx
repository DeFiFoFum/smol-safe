"use client";

import { useEffect, useMemo, useState } from "react";
import { type Address, formatEther, getAddress } from "viem";

import { type Decoded, decode4byte, decodeKnown, formatArg } from "@/lib/decode";
import { type DecimalsReader, type HumanArg, clientDecimalsSource, createDecimalsReader, humanizeArgs } from "@/lib/humanize";
import type { Call } from "@/lib/safe";
import { useWallet } from "./wallet";

function CallItem({ call, index, safe, reader, showRaw }: { call: Call; index: number; safe: Address; reader: DecimalsReader; showRaw: boolean }) {
  const known = decodeKnown(call.data);
  const [guesses, setGuesses] = useState<Decoded[] | null>(null);
  const [lookupErr, setLookupErr] = useState(false);
  useEffect(() => {
    if (known || call.data.length < 10) return;
    decode4byte(call.data)
      .then(setGuesses)
      .catch(() => setLookupErr(true));
  }, [call.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const decoded = known ?? guesses?.[0] ?? null;
  const [human, setHuman] = useState<(HumanArg | null)[]>([]);
  useEffect(() => {
    setHuman([]);
    if (!decoded) return;
    let live = true;
    humanizeArgs(decoded.signature, decoded.args, call.to, reader)
      .then((h) => live && setHuman(h))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [decoded?.signature, call.data, call.to, reader]); // eslint-disable-line react-hooks/exhaustive-deps
  const toSelf = getAddress(call.to) === getAddress(safe);
  return (
    <div className="call" data-call-view="">
      <div className="row">
        <strong>Call {index + 1}</strong>
        {decoded && <span className="mono">{decoded.signature}</span>}
        {decoded && <span className="badge muted">{decoded.source}</span>}
        {!decoded && call.data !== "0x" && <span className="error">not decoded{lookupErr ? " (4byte lookup failed)" : ""}</span>}
        {call.data === "0x" && <span className="muted">plain transfer, no data</span>}
      </div>
      {toSelf && <div className="box-amber">This call targets the Safe itself (owners, threshold, modules or guard).</div>}
      {guesses && guesses.length > 1 && !known && (
        <div className="box-amber">4byte has {guesses.length} signatures that decode this data. The first is shown. Check the raw data.</div>
      )}
      <div className="grid small">
        <span className="muted">To</span>
        <span className="mono">{call.to}</span>
        <span className="muted">Value</span>
        <span className="mono">
          {call.value.toString()} wei ({formatEther(call.value)} TAO)
        </span>
        {decoded &&
          decoded.args.map((a, i) => (
            <span key={i} style={{ display: "contents" }}>
              <span className="muted">arg {i}</span>
              {human[i] ? (
                <span>
                  <span className="mono" title={human[i]!.raw}>
                    {human[i]!.text}
                  </span>{" "}
                  <span className="muted">{human[i]!.note}</span>
                  {showRaw && (
                    <span className="mono muted" style={{ display: "block" }}>
                      {human[i]!.raw}
                    </span>
                  )}
                </span>
              ) : (
                <span className="mono">{formatArg(a)}</span>
              )}
            </span>
          ))}
        <span className="muted">Raw data</span>
        <span className="mono">{call.data}</span>
      </div>
    </div>
  );
}

/** Decoded calls. Mantissas and token amounts read as decimals; raw values show on hover or with the toggle. */
export function CallList({ calls, safe, chainId }: { calls: Call[]; safe: Address; chainId: number }) {
  const { publicClient, chainId: walletChain } = useWallet();
  const [showRaw, setShowRaw] = useState(false);
  // A new reader when the wallet's chain changes: reads that failed before run again.
  const reader = useMemo(() => createDecimalsReader(clientDecimalsSource(publicClient(chainId), chainId)), [chainId, walletChain]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div>
      <p className="row small">
        <button className="secondary" onClick={() => setShowRaw((v) => !v)}>
          {showRaw ? "Hide raw values" : "Show raw values"}
        </button>
      </p>
      {calls.map((c, i) => (
        <CallItem key={`${i}-${c.to}-${c.data}`} call={c} index={i} safe={safe} reader={reader} showRaw={showRaw} />
      ))}
    </div>
  );
}
