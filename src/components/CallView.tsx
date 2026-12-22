"use client";

import { useEffect, useState } from "react";
import { type Address, formatEther, getAddress } from "viem";

import { type Decoded, decode4byte, decodeKnown, formatArg } from "@/lib/decode";
import type { Call } from "@/lib/safe";

function CallItem({ call, index, safe }: { call: Call; index: number; safe: Address }) {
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
  const toSelf = getAddress(call.to) === getAddress(safe);
  return (
    <div className="call">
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
              <span className="mono">{formatArg(a)}</span>
            </span>
          ))}
        <span className="muted">Raw data</span>
        <span className="mono">{call.data}</span>
      </div>
    </div>
  );
}

export function CallList({ calls, safe }: { calls: Call[]; safe: Address }) {
  return (
    <div>
      {calls.map((c, i) => (
        <CallItem key={`${i}-${c.to}-${c.data}`} call={c} index={i} safe={safe} />
      ))}
    </div>
  );
}
