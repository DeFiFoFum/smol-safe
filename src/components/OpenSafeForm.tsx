"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { isAddress } from "viem";

import { CHAINS } from "@/lib/chains";

export function OpenSafeForm() {
  const router = useRouter();
  const [chainId, setChainId] = useState(964);
  const [address, setAddress] = useState("");
  const valid = isAddress(address, { strict: false });
  return (
    <section style={{ maxWidth: 560 }}>
      <h2>Open a Safe</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) router.push(`/safe/${chainId}/${address}`);
        }}
      >
        <p>
          <select value={chainId} onChange={(e) => setChainId(Number(e.target.value))}>
            {Object.values(CHAINS).map((c) => (
              <option key={c.chain.id} value={c.chain.id}>
                {c.chain.name} ({c.chain.id})
              </option>
            ))}
          </select>
        </p>
        <p>
          <input value={address} onChange={(e) => setAddress(e.target.value.trim())} placeholder="Safe address 0x..." className="mono" />
        </p>
        {address && !valid && <p className="error">Invalid address</p>}
        <button type="submit" disabled={!valid}>
          Open Safe
        </button>
      </form>
    </section>
  );
}
