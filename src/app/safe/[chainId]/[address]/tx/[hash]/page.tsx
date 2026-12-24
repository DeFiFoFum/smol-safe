"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Address, type Hex, getAddress } from "viem";

import { CallList } from "@/components/CallView";
import { GasHint } from "@/components/GasHint";
import { api } from "@/components/useSafe";
import { useWallet } from "@/components/wallet";
import { chainConfig, isSupportedChain } from "@/lib/chains";
import { castCommands } from "@/lib/cli";
import { cancelMessage, recoverCreator } from "@/lib/creator";
import { type SafeTx, callsOf, safeTxArgs, safeTxTypedData, sameSafeTx } from "@/lib/safe";
import { SAFE_ABI } from "@/lib/safeAbi";
import { type SafeTxJson, txFromJson } from "@/lib/serialize";
import { type SignatureKind, normalizeSignature, recoverSafeSigner } from "@/lib/signatures";
import { type Verification, proposalState, verifyProposal } from "@/lib/verify";

interface ApiProposal {
  proposal: {
    safeTxHash: string;
    chainId: number;
    safe: string;
    nonce: string;
    tx: SafeTxJson;
    title: string;
    createdBy: string;
    creatorSignature: string | null;
    createdAt: number;
    executedTxHash: string | null;
    cancelledAt: number | null;
    cancelledBy: string | null;
  };
  signatures: { signer: string; signature: Hex; kind: SignatureKind; createdAt: number }[];
  state: string;
}

export default function ProposalPage() {
  const p = useParams<{ chainId: string; address: string; hash: string }>();
  const chainId = Number(p.chainId);
  if (!isSupportedChain(chainId)) return <div className="box-red">Unsupported chain</div>;
  return <Proposal chainId={chainId} safe={getAddress(p.address)} hash={p.hash.toLowerCase() as Hex} />;
}

function Proposal({ chainId, safe, hash }: { chainId: number; safe: Address; hash: Hex }) {
  const { account, chainId: walletChain, publicClient, walletClient } = useWallet();
  const [data, setData] = useState<ApiProposal | null>(null);
  const [tx, setTx] = useState<SafeTx | null>(null);
  const [v, setV] = useState<Verification | null>(null);
  const [creatorOk, setCreatorOk] = useState<boolean | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  /** The proposal this page shows now. A load for an older proposal is dropped. */
  const current = useRef(`${chainId}:${safe}:${hash}`);

  // A new proposal identity clears everything verified for the previous one.
  useEffect(() => {
    current.current = `${chainId}:${safe}:${hash}`;
    setData(null);
    setTx(null);
    setV(null);
    setCreatorOk(null);
    setErr(null);
    setNote(null);
  }, [chainId, safe, hash]);

  /** Loads the stored row and verifies it against the chain, in this browser. */
  const verifyNow = useCallback(async () => {
    const key = `${chainId}:${safe}:${hash}`;
    const d = await api<ApiProposal>(`/api/proposals/${hash}`);
    if (getAddress(d.proposal.safe) !== safe || d.proposal.chainId !== chainId) throw new Error("the proposal is for another Safe or chain");
    const t = txFromJson(d.proposal.tx);
    const nv = await verifyProposal({
      client: publicClient(chainId),
      chainId,
      safe,
      tx: t,
      storedSafeTxHash: hash,
      signatures: d.signatures,
      executor: account ?? undefined,
    });
    const c =
      d.proposal.creatorSignature && d.proposal.createdBy !== "unknown"
        ? (await recoverCreator(chainId, safe, hash, d.proposal.creatorSignature as Hex)) === d.proposal.createdBy
        : false;
    return { key, d, t, nv, c };
  }, [hash, safe, chainId, account, walletChain]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async () => {
    setErr(null);
    try {
      const r = await verifyNow();
      if (r.key !== current.current) return;
      setData(r.d);
      setTx(r.t);
      setV(r.nv);
      setCreatorOk(r.c);
    } catch (e) {
      setErr((e as Error).message.split("\n")[0]);
    }
  }, [verifyNow]);

  useEffect(() => {
    load();
  }, [load]);

  /** execTransaction gas for the gas hint, only when the verified proposal can execute. */
  const estimateExec = useMemo(() => {
    if (!account || !tx || !v?.canExecute || !v.signatureBytes) return undefined;
    const sigs = v.signatureBytes;
    return () =>
      publicClient(chainId).estimateContractGas({ account, address: safe, abi: SAFE_ABI, functionName: "execTransaction", args: [...safeTxArgs(tx), sigs] });
  }, [account, tx, v, chainId, safe, walletChain]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Fresh verification right before an action. The fresh tx must equal the shown tx in every
   * field, the nonce included. The action then uses exactly the verified tx and hash.
   */
  const fresh = async (): Promise<{ v: Verification; tx: SafeTx }> => {
    const r = await verifyNow();
    if (r.key !== current.current) throw new Error("the page changed; try again");
    if (!tx || !sameSafeTx(r.t, tx)) throw new Error("the stored tx is not the tx on screen; reload the page");
    setV(r.nv);
    if (!r.nv.hashOk) throw new Error(`blocked: ${r.nv.hashError}`);
    return { v: r.nv, tx: r.t };
  };

  const act = async (name: string, f: () => Promise<void>) => {
    setBusy(name);
    setNote(null);
    setErr(null);
    try {
      await f();
      await load();
    } catch (e) {
      setErr((e as Error).message.split("\n")[0]);
    } finally {
      setBusy(null);
    }
  };

  const sign = (kind: SignatureKind) =>
    act(kind, async () => {
      if (!account) throw new Error("connect a wallet");
      const { v: nv, tx: vtx } = await fresh();
      const wc = walletClient(chainId);
      const raw =
        kind === "eip712"
          ? await wc.signTypedData({ account, ...safeTxTypedData(chainId, safe, vtx) })
          : await wc.signMessage({ account, message: { raw: nv.hashes.safeTxHash } });
      const sig = normalizeSignature(raw, kind);
      const signer = await recoverSafeSigner(nv.hashes.safeTxHash, sig);
      if (signer !== account) throw new Error(`the wallet signature recovers to ${signer}, not ${account}. Nothing was sent.`);
      await api(`/api/proposals/${hash}/signatures`, { method: "POST", body: JSON.stringify({ signature: sig, kind, signer }) });
      setNote("Signature stored.");
    });

  const approveOnChain = () =>
    act("approve", async () => {
      if (!account) throw new Error("connect a wallet");
      const { v: nv } = await fresh();
      const pc = publicClient(chainId);
      const { request } = await pc.simulateContract({ account, address: safe, abi: SAFE_ABI, functionName: "approveHash", args: [nv.hashes.safeTxHash] });
      const h = await walletClient(chainId).writeContract(request);
      setNote(`approveHash sent: ${h}. Waiting for the receipt...`);
      await pc.waitForTransactionReceipt({ hash: h });
    });

  const execute = () =>
    act("execute", async () => {
      if (!account) throw new Error("connect a wallet");
      const { v: nv, tx: vtx } = await fresh();
      if (!nv.canExecute || !nv.signatureBytes) throw new Error(`blocked: ${nv.count} of ${nv.safe.threshold} confirmations, or the nonce is not current`);
      const pc = publicClient(chainId);
      const { request } = await pc.simulateContract({
        account,
        address: safe,
        abi: SAFE_ABI,
        functionName: "execTransaction",
        args: [...safeTxArgs(vtx), nv.signatureBytes],
      });
      const nonceNow = await pc.readContract({ address: safe, abi: SAFE_ABI, functionName: "nonce", blockNumber: await pc.getBlockNumber({ cacheTime: 0 }) });
      if (nonceNow !== vtx.nonce) throw new Error(`blocked: the Safe nonce is now ${nonceNow}, not ${vtx.nonce}`);
      const h = await walletClient(chainId).writeContract(request);
      setNote(`execTransaction sent: ${h}. Waiting for the receipt...`);
      const r = await pc.waitForTransactionReceipt({ hash: h });
      if (r.status !== "success") throw new Error(`execTransaction reverted in ${h}`);
      await api(`/api/proposals/${hash}/execution`, { method: "POST", body: JSON.stringify({ txHash: h }) });
      setNote(`Executed in ${h}.`);
    });

  const cancel = () =>
    act("cancel", async () => {
      if (!account) throw new Error("connect a wallet");
      const signature = await walletClient(chainId).signMessage({ account, message: cancelMessage(chainId, safe, hash) });
      await api(`/api/proposals/${hash}/cancel`, { method: "POST", body: JSON.stringify({ signature, signer: account }) });
      setNote("Proposal cancelled in this app.");
    });

  const copy = (name: string, text: string) =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(name),
      () => setCopied(null),
    );

  if (err && !data) return <div className="box-red">{err}</div>;
  if (!data || !tx) return <p className="muted">Loading...</p>;

  const wrongChain = walletChain !== chainId;
  const isOwner = !!account && !!v?.safe.owners.includes(account);
  const signedOffchain = !!account && data.signatures.some((s) => s.signer.toLowerCase() === account.toLowerCase());
  const approvedOnchain = !!account && !!v?.approvals.includes(account);
  const alreadySigned = signedOffchain || approvedOnchain;
  const chainState = v
    ? proposalState({ nonce: tx.nonce, chainNonce: v.safe.nonce, executed: !!data.proposal.executedTxHash || data.state === "executed", confirmations: v.count, threshold: v.safe.threshold })
    : data.state;
  // Cancelled and expired are app states from the server; executed and stale come from the chain.
  const appClosed = data.state === "cancelled" || data.state === "expired";
  const state = chainState !== "executed" && chainState !== "stale" && appClosed ? data.state : chainState;
  const blocked = !v || !v.hashOk;
  const open = state !== "executed" && state !== "stale" && !appClosed;
  const isCreator =
    !!account && !!data.proposal.creatorSignature && creatorOk === true && data.proposal.createdBy.toLowerCase() === account.toLowerCase();
  const signDisabled = blocked || !open || !account || wrongChain || !isOwner || signedOffchain || !!busy;
  const execDisabled = blocked || !v?.canExecute || !account || wrongChain || !open || !!busy;

  return (
    <>
      <section className="secure">
        <h2>
          Proposal <span className={`badge state-${state}`}>{state}</span>
        </h2>
        <div className="grid">
          <span className="muted">Title</span>
          <span>{data.proposal.title || <span className="muted">(no title)</span>}</span>
          <span className="muted">Safe</span>
          <span className="mono">{safe}</span>
          <span className="muted">Chain</span>
          <span>
            {chainConfig(chainId).chain.name} ({chainId})
          </span>
          <span className="muted">Nonce</span>
          <span className="mono">
            {tx.nonce.toString()} {v && <span className="muted">(Safe nonce now {v.safe.nonce.toString()})</span>}
          </span>
          <span className="muted">Created by</span>
          <span className="mono small">
            {data.proposal.createdBy} at {new Date(data.proposal.createdAt).toISOString()}
            {creatorOk ? (
              <div>
                creator signature checked in this browser;{" "}
                {v?.safe.owners.includes(getAddress(data.proposal.createdBy)) ? "a current owner" : <span className="error">NOT a current owner</span>}
              </div>
            ) : (
              <div className="error">unverified claim: no valid creator signature. Anyone with the app password can write any name here.</div>
            )}
          </span>
          {data.proposal.executedTxHash && (
            <>
              <span className="muted">Executed in</span>
              <span className="mono">{data.proposal.executedTxHash}</span>
            </>
          )}
        </div>
        {v && !v.nonceMatches && open && (
          <div className="box-amber">
            The proposal nonce {tx.nonce.toString()} is not the Safe nonce {v.safe.nonce.toString()}. It cannot execute now.
          </div>
        )}
        {state === "cancelled" && (
          <div className="box-amber">
            Cancelled in this app by {data.proposal.cancelledBy}. Existing signatures are still valid on chain until a Safe
            transaction uses nonce {tx.nonce.toString()}.
          </div>
        )}
        {state === "expired" && <div className="box-amber">Expired: no owner signed it within 7 days. Create it again to continue.</div>}
        {state === "stale" && <div className="box-red">Nonce {tx.nonce.toString()} was used by another transaction. This proposal can never execute.</div>}
      </section>

      <section className="secure">
        <h2>Hashes (compare these on the hardware wallet and with the batch file)</h2>
        {v && !v.hashOk && <div className="box-red">HASH CHECK FAILED: {v.hashError}. Signing and executing are blocked.</div>}
        {v && v.hashOk && <div className="box-green">safeTxHash computed in this browser equals Safe.getTransactionHash on chain and the stored hash.</div>}
        <div className="grid">
          <span className="muted">safeTxHash (browser)</span>
          <span className="mono">{v?.hashes.safeTxHash ?? "..."}</span>
          <span className="muted">safeTxHash (on chain)</span>
          <span className="mono">{v?.onchainHash ?? "..."}</span>
          <span className="muted">safeTxHash (stored)</span>
          <span className="mono">{data.proposal.safeTxHash}</span>
          <span className="muted">EIP-712 domain hash</span>
          <span className="mono">{v?.hashes.domainHash ?? "..."}</span>
          <span className="muted">EIP-712 message hash</span>
          <span className="mono">{v?.hashes.messageHash ?? "..."}</span>
        </div>
        <p className="small muted">
          A Ledger signing EIP-712 in blind mode shows the domain hash and the message hash. They must match the two lines above. With the
          personal_sign fallback the device shows the safeTxHash itself.
        </p>
        <h2 style={{ marginTop: 14 }}>Verify without this app</h2>
        <p className="small">
          This page and its hashes come from the app server. Do not trust them alone. Compare the hash on your device with a hash from an
          independent channel: the batch file from the proposer, or these Foundry commands run on your own machine against a public RPC.
          Check that the arguments match the batch file before you run them.
        </p>
        {(() => {
          const cmd = castCommands(chainId, safe, tx);
          const rows: [string, string][] = [
            ["safeTxHash", cmd.safeTxHash],
            ["EIP-712 domain hash", cmd.domainHash],
            ["EIP-712 message hash", cmd.messageHash],
          ];
          return rows.map(([name, c]) => (
            <div key={name} className="call">
              <div className="row">
                <strong className="small">{name}</strong>
                <button className="secondary" onClick={() => copy(name, c)}>
                  {copied === name ? "Copied" : "Copy"}
                </button>
              </div>
              <pre className="mono small" style={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
                {c}
              </pre>
            </div>
          ));
        })()}
      </section>

      <section className="secure">
        <h2>Safe transaction</h2>
        <div className="grid small">
          <span className="muted">to</span>
          <span className="mono">{tx.to}</span>
          <span className="muted">operation</span>
          <span>{tx.operation === 1 ? "1 (DELEGATECALL to MultiSendCallOnly)" : "0 (CALL)"}</span>
          <span className="muted">value</span>
          <span className="mono">{tx.value.toString()}</span>
          <span className="muted">safeTxGas, baseGas, gasPrice</span>
          <span className="mono">
            {tx.safeTxGas.toString()}, {tx.baseGas.toString()}, {tx.gasPrice.toString()}
          </span>
          <span className="muted">gasToken, refundReceiver</span>
          <span className="mono">
            {tx.gasToken}, {tx.refundReceiver}
          </span>
        </div>
        <details>
          <summary className="small">Raw Safe tx data</summary>
          <pre className="mono small">{tx.data}</pre>
        </details>
        <CallList calls={safeCalls(tx)} safe={safe} chainId={chainId} />
      </section>

      <section className="secure">
        <h2>
          Confirmations {v ? `${v.count} of ${v.safe.threshold}` : ""}
        </h2>
        <table>
          <thead>
            <tr>
              <th>Owner</th>
              <th>Type</th>
              <th>Check</th>
            </tr>
          </thead>
          <tbody>
            {data.signatures.map((s, i) => {
              const c = v?.signatures[i];
              return (
                <tr key={s.signer}>
                  <td className="mono small">{s.signer}</td>
                  <td>{s.kind === "eip712" ? "EIP-712 signature" : "eth_sign signature"}</td>
                  <td className={c?.ok ? "" : "error"}>{c ? (c.ok ? "valid owner signature" : `dropped: ${c.reason}`) : "..."}</td>
                </tr>
              );
            })}
            {v?.approvals.map((a) => (
              <tr key={`a-${a}`}>
                <td className="mono small">{a}</td>
                <td>on-chain approveHash</td>
                <td>approvedHashes is set</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="secure">
        <h2>Actions</h2>
        {!account && <div className="box-amber">Connect a wallet to sign or execute.</div>}
        {account && wrongChain && (
          <div className="box-amber row">
            The wallet is on chain {walletChain}, not {chainId}. Switch it with the button at the top of the page.
          </div>
        )}
        {account && !wrongChain && !isOwner && <div className="box-amber">The connected account is not an owner. It can execute only.</div>}
        {blocked && <div className="box-red">Blocked: the hash check failed or is not done.</div>}
        {open && <GasHint chainId={chainId} estimateGas={estimateExec} />}
        <div className="row">
          <button disabled={signDisabled} onClick={() => sign("eip712")}>
            {busy === "eip712" ? "Signing..." : "Sign (EIP-712)"}
          </button>
          <button className="secondary" disabled={signDisabled} onClick={() => sign("eth_sign")}>
            {busy === "eth_sign" ? "Signing..." : "Sign the hash (personal_sign fallback)"}
          </button>
          <button className="secondary" disabled={blocked || !open || !account || wrongChain || !isOwner || approvedOnchain || !!busy} onClick={approveOnChain}>
            {busy === "approve" ? "Approving..." : "Approve on chain (approveHash)"}
          </button>
          <button disabled={execDisabled} onClick={execute}>
            {busy === "execute" ? "Executing..." : "Execute"}
          </button>
          <button className="secondary" onClick={() => load()} disabled={!!busy}>
            Reload
          </button>
          <button className="secondary" disabled={!open || !account || !(isOwner || isCreator) || !!busy} onClick={cancel}>
            {busy === "cancel" ? "Cancelling..." : "Cancel proposal"}
          </button>
        </div>
        {v && !v.canExecute && open && !blocked && (
          <p className="small muted">
            Execute needs {v.safe.threshold.toString()} valid confirmations at the current nonce. It has {v.count}. Owners must
            sign (or approveHash) first; the sender of the transaction does not count by itself.
            {v.executorApprovalUnbound
              ? " Your own approveHash does not count when you send the transaction, because the Safe accepts it for the sender with any hash. Sign, or execute from another account."
              : ""}
          </p>
        )}
        {alreadySigned && <p className="small muted">You have confirmed this proposal.</p>}
        {note && <div className="box-green">{note}</div>}
        {err && <div className="box-red">{err}</div>}
      </section>
    </>
  );
}

function safeCalls(tx: SafeTx) {
  try {
    return callsOf(tx);
  } catch {
    return [{ to: tx.to, value: tx.value, data: tx.data }];
  }
}
