/**
 * Independent verification of a stored proposal against the chain. The browser runs this
 * before it lets anyone sign or execute, so a changed database row or a wrong server cannot
 * change what is signed: the hash is rebuilt from the tx fields and compared with
 * Safe.getTransactionHash, and every stored signature is recovered again.
 */
import { type Address, type Hex, type PublicClient, getAddress } from "viem";

import { SAFE_ABI } from "./safeAbi";
import {
  type SafeTx,
  type SafeTxHashes,
  type SignatureEntry,
  approvedHashSignature,
  assertSafeTxPolicy,
  buildSignatureBytes,
  safeTxArgs,
  safeTxHashes,
} from "./safe";
import { recoverSafeSigner } from "./signatures";

export interface StoredSignature {
  signer: string;
  signature: Hex;
}

export interface SafeState {
  block: bigint;
  nonce: bigint;
  threshold: bigint;
  owners: Address[];
  version: string;
}

export async function readSafeState(client: PublicClient, safe: Address, block?: bigint): Promise<SafeState> {
  const blockNumber = block ?? (await client.getBlockNumber({ cacheTime: 0 }));
  const c = { address: safe, abi: SAFE_ABI, blockNumber } as const;
  const [nonce, threshold, owners, version] = await Promise.all([
    client.readContract({ ...c, functionName: "nonce" }),
    client.readContract({ ...c, functionName: "getThreshold" }),
    client.readContract({ ...c, functionName: "getOwners" }),
    client.readContract({ ...c, functionName: "VERSION" }),
  ]);
  return { block: blockNumber, nonce, threshold, owners: owners.map((o) => getAddress(o)), version };
}

export async function onchainTxHash(client: PublicClient, safe: Address, tx: SafeTx, blockNumber?: bigint): Promise<Hex> {
  return client.readContract({
    address: safe,
    abi: SAFE_ABI,
    functionName: "getTransactionHash",
    args: [...safeTxArgs(tx), tx.nonce],
    blockNumber,
  });
}

export type ProposalState = "pending" | "queued" | "ready" | "executed" | "stale";

export interface SignerCheck {
  claimed: string;
  recovered: Address | null;
  ok: boolean;
  reason?: string;
}

export interface Verification {
  hashes: SafeTxHashes;
  onchainHash: Hex | null;
  onchainDomain: Hex | null;
  /** All three hashes agree: local, stored and on chain. Signing and executing need this. */
  hashOk: boolean;
  hashError?: string;
  safe: SafeState;
  signatures: SignerCheck[];
  /** Owners with approvedHashes(owner, hash) != 0. */
  approvals: Address[];
  /** Valid owner confirmations: off-chain signatures and on-chain approvals, one per owner. */
  confirmations: SignatureEntry[];
  /** The executor's own approveHash was left out: from that account it is not bound to the hash. */
  executorApprovalUnbound: boolean;
  count: number;
  nonceMatches: boolean;
  canExecute: boolean;
  /** execTransaction signatures, or null when execution is not allowed. */
  signatureBytes: Hex | null;
}

export async function verifyProposal(args: {
  client: PublicClient;
  chainId: number;
  safe: Address;
  tx: SafeTx;
  storedSafeTxHash: Hex;
  signatures: StoredSignature[];
  /** The connected account that would send execTransaction. It never counts as a confirmation. */
  executor?: Address;
}): Promise<Verification> {
  const { client, chainId, tx } = args;
  const safe = getAddress(args.safe);
  const state = await readSafeState(client, safe);
  const block = state.block;


  let hashError: string | undefined;
  try {
    assertSafeTxPolicy(chainId, tx);
  } catch (e) {
    hashError = `policy: ${(e as Error).message}`;
  }
  const hashes: SafeTxHashes = safeTxHashes(chainId, safe, tx);

  const clientChainId = await client.getChainId();
  if (clientChainId !== chainId) hashError ??= `RPC chain ${clientChainId} is not ${chainId}`;
  if (state.version !== "1.4.1") hashError ??= `Safe version ${state.version} is not 1.4.1`;

  const [onchainHash, onchainDomain] = await Promise.all([
    onchainTxHash(client, safe, tx, block).catch(() => null),
    client.readContract({ address: safe, abi: SAFE_ABI, functionName: "domainSeparator", blockNumber: block }).catch(() => null),
  ]);
  if (onchainHash === null) hashError ??= "could not read getTransactionHash on chain";
  else if (onchainHash !== hashes.safeTxHash) hashError ??= "local safeTxHash differs from Safe.getTransactionHash";
  if (args.storedSafeTxHash.toLowerCase() !== hashes.safeTxHash) hashError ??= "stored safeTxHash differs from the hash of the stored fields";
  if (onchainDomain !== null && onchainDomain !== hashes.domainHash) hashError ??= "domain hash differs from Safe.domainSeparator";
  const hashOk = hashError === undefined;

  const owners = new Set(state.owners);
  const confirmations = new Map<Address, SignatureEntry>();
  const checks: SignerCheck[] = [];
  for (const s of args.signatures) {
    try {
      const recovered = await recoverSafeSigner(hashes.safeTxHash, s.signature);
      let reason: string | undefined;
      if (recovered.toLowerCase() !== s.signer.toLowerCase()) reason = "recovered address differs from the stored signer";
      else if (!owners.has(recovered)) reason = "not a current owner";
      else if (confirmations.has(recovered)) reason = "duplicate";
      if (!reason) confirmations.set(recovered, { signer: recovered, data: s.signature });
      checks.push({ claimed: s.signer, recovered, ok: !reason, reason });
    } catch (e) {
      checks.push({ claimed: s.signer, recovered: null, ok: false, reason: (e as Error).message });
    }
  }

  const approved = await Promise.all(
    state.owners.map((o) =>
      client.readContract({ address: safe, abi: SAFE_ABI, functionName: "approvedHashes", args: [o, hashes.safeTxHash], blockNumber: block }),
    ),
  );
  const approvals = state.owners.filter((_, i) => approved[i] !== 0n);
  for (const o of approvals) if (!confirmations.has(o)) confirmations.set(o, { signer: o, data: approvedHashSignature(o) });

  // No v = 1 entry is ever built for the sender: the Safe accepts it for msg.sender with any hash,
  // so it would let the same calls execute again at a later nonce. Every entry used must be bound
  // to this safeTxHash. An approveHash entry of the sender is not bound either (the Safe checks
  // msg.sender first), so it is not used when that owner sends the transaction.
  const ex = args.executor ? getAddress(args.executor) : null;
  const list = [...confirmations.values()];
  const usable = list.filter((c) => !(ex && c.signer === ex && approvals.includes(c.signer) && c.data === approvedHashSignature(c.signer)));
  const executorApprovalUnbound = usable.length < list.length;
  const count = list.length;
  const nonceMatches = tx.nonce === state.nonce;
  const canExecute = hashOk && nonceMatches && state.threshold > 0n && BigInt(usable.length) >= state.threshold;
  let signatureBytes: Hex | null = null;
  if (canExecute) {
    const sorted = [...usable].sort((a, b) => (BigInt(a.signer) < BigInt(b.signer) ? -1 : 1));
    signatureBytes = buildSignatureBytes(sorted.slice(0, Number(state.threshold)));
  }

  return {
    hashes,
    onchainHash,
    onchainDomain,
    hashOk,
    hashError,
    safe: state,
    signatures: checks,
    approvals,
    confirmations: list,
    executorApprovalUnbound,
    count,
    nonceMatches,
    canExecute,
    signatureBytes,
  };
}

/** Proposal state from the chain nonce and whether this exact hash was executed. */
export function proposalState(args: {
  nonce: bigint;
  chainNonce: bigint;
  executed: boolean;
  confirmations: number;
  threshold: bigint;
}): ProposalState {
  if (args.executed) return "executed";
  if (args.chainNonce > args.nonce) return "stale";
  if (args.chainNonce < args.nonce) return "queued";
  return BigInt(args.confirmations) >= args.threshold ? "ready" : "pending";
}
