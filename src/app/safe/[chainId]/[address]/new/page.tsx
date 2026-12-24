"use client";

import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { type Address, type Hex, encodeFunctionData, formatEther, getAddress, isAddress, isHex, parseEther } from "viem";

import { CallList } from "@/components/CallView";
import { SafeInfo } from "@/components/SafeInfo";
import { api, useSafeState } from "@/components/useSafe";
import { useWallet } from "@/components/wallet";
import { isSupportedChain } from "@/lib/chains";
import { creatorMessage } from "@/lib/creator";
import { type Call, assertSafeTxPolicy, buildSafeTx, safeTxHashes } from "@/lib/safe";
import { SAFE_ABI, SENTINEL_OWNERS } from "@/lib/safeAbi";
import { callToJson } from "@/lib/serialize";
import { parseBuilderBatch, parseProposalQuery, proposalQuery } from "@/lib/txbuilder";

interface Row {
  to: string;
  value: string; // TAO, decimal
  data: string;
}

const EMPTY: Row = { to: "", value: "0", data: "0x" };

function rowToCall(r: Row): Call {
  if (!isAddress(r.to, { strict: false })) throw new Error(`invalid target "${r.to}"`);
  if (!isHex(r.data) || r.data.length % 2 !== 0) throw new Error(`invalid data for ${r.to}`);
  return { to: getAddress(r.to), value: parseEther(r.value || "0"), data: r.data.toLowerCase() as Hex };
}

function callToRow(c: Call): Row {
  return { to: c.to, value: formatEther(c.value), data: c.data };
}

export default function NewProposalPage() {
  return (
    <Suspense>
      <NewProposal />
    </Suspense>
  );
}

function NewProposal() {
  const params = useParams<{ chainId: string; address: string }>();
  const chainId = Number(params.chainId);
  const safe = getAddress(params.address) as Address;
  const search = useSearchParams();
  const router = useRouter();
  const { account, walletClient } = useWallet();
  const [signCreator, setSignCreator] = useState(true);
  const { state, error } = useSafeState(chainId, safe);

  const [rows, setRows] = useState<Row[]>([EMPTY]);
  const [nonce, setNonce] = useState("");
  const [title, setTitle] = useState("");
  const [importText, setImportText] = useState("");
  const [msg, setMsg] = useState<{ kind: "error" | "ok"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [owners, setOwners] = useState<Address[] | null>(null);

  useEffect(() => {
    try {
      const q = parseProposalQuery(new URLSearchParams(search.toString()));
      if (q) {
        setRows(q.calls.map(callToRow));
        if (q.nonce !== undefined) setNonce(q.nonce.toString());
      }
    } catch (e) {
      setMsg({ kind: "error", text: `URL proposal: ${(e as Error).message}` });
    }
  }, [search]);

  useEffect(() => {
    if (state && owners === null) setOwners(state.owners);
    if (state && nonce === "" && !search.get("nonce")) setNonce(state.nonce.toString());
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  const preview = useMemo(() => {
    try {
      const calls = rows.map(rowToCall);
      if (!/^[0-9]+$/.test(nonce)) throw new Error("nonce must be a number");
      const tx = buildSafeTx(chainId, calls, BigInt(nonce));
      assertSafeTxPolicy(chainId, tx);
      return { calls, tx, hashes: safeTxHashes(chainId, safe, tx), error: null };
    } catch (e) {
      return { calls: null, tx: null, hashes: null, error: (e as Error).message };
    }
  }, [rows, nonce, chainId, safe]);

  if (!isSupportedChain(chainId)) return <div className="box-red">Unsupported chain</div>;

  const addCall = (c: Call) => setRows((r) => [...r.filter((x) => x.to !== "" || x.data !== "0x"), callToRow(c)]);

  const doImport = (text: string) => {
    try {
      const { calls, name } = parseBuilderBatch(JSON.parse(text), chainId);
      setRows(calls.map(callToRow));
      if (name && !title) setTitle(name);
      setMsg({ kind: "ok", text: `Imported ${calls.length} calls.` });
    } catch (e) {
      setMsg({ kind: "error", text: `Import: ${(e as Error).message}` });
    }
  };

  const submit = async () => {
    if (!preview.calls) return;
    setBusy(true);
    setMsg(null);
    try {
      let creatorSignature: Hex | undefined;
      if (account && signCreator) {
        creatorSignature = await walletClient(chainId).signMessage({ account, message: creatorMessage(chainId, safe, preview.hashes!.safeTxHash) });
      }
      const r = await api<{ safeTxHash: string }>("/api/proposals", {
        method: "POST",
        body: JSON.stringify({ chainId, safe, nonce, title, createdBy: account ?? undefined, creatorSignature, calls: preview.calls.map(callToJson) }),
      });
      if (r.safeTxHash !== preview.hashes!.safeTxHash) throw new Error("the server returned another safeTxHash");
      router.push(`/safe/${chainId}/${safe}/tx/${r.safeTxHash}`);
    } catch (e) {
      setMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const nonceWarn = state && preview.tx && preview.tx.nonce !== state.nonce;

  return (
    <>
      <SafeInfo chainId={chainId} safe={safe} state={state} error={error} />

      <section>
        <h2>Import a Safe Transaction Builder batch</h2>
        <div className="row">
          <input
            type="file"
            accept="application/json,.json"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) doImport(await f.text());
            }}
          />
        </div>
        <textarea rows={4} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder="or paste the batch JSON here" />
        <p>
          <button className="secondary" onClick={() => doImport(importText)} disabled={!importText}>
            Import pasted JSON
          </button>
        </p>
      </section>

      {owners && state && <SignerEditor safe={safe} owners={owners} setOwners={setOwners} threshold={state.threshold} addCall={addCall} />}

      <section>
        <h2>Calls</h2>
        {rows.map((r, i) => (
          <div key={i} className="call">
            <div className="row">
              <strong>Call {i + 1}</strong>
              <button className="secondary" onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                Remove
              </button>
            </div>
            <p>
              <input className="mono" placeholder="To 0x..." value={r.to} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, to: e.target.value.trim() } : x)))} />
            </p>
            <p>
              <input placeholder="Value in TAO" value={r.value} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, value: e.target.value.trim() } : x)))} />
            </p>
            <textarea rows={2} placeholder="Data 0x..." value={r.data} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, data: e.target.value.trim() } : x)))} />
          </div>
        ))}
        <p>
          <button className="secondary" onClick={() => setRows([...rows, EMPTY])}>
            Add call
          </button>
        </p>
        <div className="grid">
          <span className="muted">Nonce</span>
          <input value={nonce} onChange={(e) => setNonce(e.target.value.trim())} />
          <span className="muted">Title</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="optional" />
        </div>
        {nonceWarn && (
          <div className="box-amber">
            Nonce {preview.tx!.nonce.toString()} is not the Safe nonce {state!.nonce.toString()}. It can execute only after the earlier nonces.
          </div>
        )}
      </section>

      <section className="secure">
        <h2>Preview</h2>
        {preview.error && <div className="box-red">{preview.error}</div>}
        {preview.tx && preview.hashes && (
          <>
            <div className="grid small">
              <span className="muted">Safe tx to</span>
              <span className="mono">
                {preview.tx.to} (operation {preview.tx.operation === 1 ? "1, DELEGATECALL to MultiSendCallOnly" : "0, CALL"})
              </span>
              <span className="muted">safeTxHash</span>
              <span className="mono">{preview.hashes.safeTxHash}</span>
            </div>
            <CallList calls={preview.calls!} safe={safe} chainId={chainId} />
            <p className="small muted">
              Share link:{" "}
              <span className="mono">
                {typeof window !== "undefined" ? window.location.origin : ""}/safe/{chainId}/{safe}/new?{proposalQuery(preview.calls!, preview.tx.nonce)}
              </span>
            </p>
          </>
        )}
        {account ? (
          <label className="row small">
            <input type="checkbox" style={{ width: "auto" }} checked={signCreator} onChange={(e) => setSignCreator(e.target.checked)} />
            Sign a creator message with {account} (a personal_sign of the chain, Safe and safeTxHash). Without it, the creator shows as an
            unverified claim.
          </label>
        ) : (
          <p className="small muted">No wallet is connected. The proposal will have no verified creator.</p>
        )}
        <p className="row">
          <button onClick={submit} disabled={!preview.tx || busy || !state}>
            {busy ? "Saving..." : "Create proposal"}
          </button>
          {msg && <span className={msg.kind === "error" ? "error" : ""}>{msg.text}</span>}
        </p>
      </section>
    </>
  );
}

/**
 * Owner changes. The Safe stores owners as a linked list, so removeOwner and swapOwner need the
 * previous owner. The list here follows each added change, so several changes in one batch
 * use the right previous owner.
 */
function SignerEditor({
  safe,
  owners,
  setOwners,
  threshold,
  addCall,
}: {
  safe: Address;
  owners: Address[];
  setOwners: (o: Address[]) => void;
  threshold: bigint;
  addCall: (c: Call) => void;
}) {
  const [addr, setAddr] = useState("");
  const [newThreshold, setNewThreshold] = useState(threshold.toString());
  const [swapFrom, setSwapFrom] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const prev = (o: Address) => {
    const i = owners.indexOf(o);
    return i <= 0 ? SENTINEL_OWNERS : owners[i - 1];
  };
  const th = () => {
    if (!/^[1-9][0-9]*$/.test(newThreshold)) throw new Error("threshold must be at least 1");
    return BigInt(newThreshold);
  };
  const run = (f: () => void) => {
    setErr(null);
    try {
      f();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const call = (data: Hex): Call => ({ to: safe, value: 0n, data });

  return (
    <section>
      <h2>Edit signers</h2>
      <p className="small muted">Owners after the changes added so far:</p>
      <div className="mono small">
        {owners.map((o) => (
          <div key={o} className="row">
            {o}
            <button
              className="secondary"
              onClick={() =>
                run(() => {
                  const t = th();
                  if (t > BigInt(owners.length - 1)) throw new Error("threshold is above the owner count after removal");
                  addCall(call(encodeFunctionData({ abi: SAFE_ABI, functionName: "removeOwner", args: [prev(o), o, t] })));
                  setOwners(owners.filter((x) => x !== o));
                })
              }
            >
              Remove
            </button>
            <button className="secondary" onClick={() => setSwapFrom(o)}>
              Swap
            </button>
          </div>
        ))}
      </div>
      <div className="grid" style={{ marginTop: 10 }}>
        <span className="muted">Address</span>
        <input className="mono" value={addr} onChange={(e) => setAddr(e.target.value.trim())} placeholder="0x..." />
        <span className="muted">Threshold</span>
        <input value={newThreshold} onChange={(e) => setNewThreshold(e.target.value.trim())} />
      </div>
      <p className="row">
        <button
          className="secondary"
          onClick={() =>
            run(() => {
              if (!isAddress(addr, { strict: false })) throw new Error("invalid address");
              const a = getAddress(addr);
              if (owners.includes(a)) throw new Error("already an owner");
              const t = th();
              if (t > BigInt(owners.length + 1)) throw new Error("threshold is above the owner count");
              addCall(call(encodeFunctionData({ abi: SAFE_ABI, functionName: "addOwnerWithThreshold", args: [a, t] })));
              setOwners([a, ...owners]);
            })
          }
        >
          Add owner
        </button>
        <button
          className="secondary"
          disabled={!swapFrom}
          onClick={() =>
            run(() => {
              if (!isAddress(addr, { strict: false })) throw new Error("invalid address");
              const a = getAddress(addr);
              const old = swapFrom as Address;
              if (owners.includes(a)) throw new Error("already an owner");
              addCall(call(encodeFunctionData({ abi: SAFE_ABI, functionName: "swapOwner", args: [prev(old), old, a] })));
              setOwners(owners.map((x) => (x === old ? a : x)));
              setSwapFrom("");
            })
          }
        >
          Swap {swapFrom ? `${swapFrom.slice(0, 8)}...` : "(pick an owner)"} for address
        </button>
        <button
          className="secondary"
          onClick={() =>
            run(() => {
              const t = th();
              if (t > BigInt(owners.length)) throw new Error("threshold is above the owner count");
              addCall(call(encodeFunctionData({ abi: SAFE_ABI, functionName: "changeThreshold", args: [t] })));
            })
          }
        >
          Change threshold
        </button>
      </p>
      {err && <div className="box-red">{err}</div>}
    </section>
  );
}
