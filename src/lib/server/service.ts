/**
 * Server rules for proposals and signatures. The server never signs. It stores only what it
 * verified against the chain: the safeTxHash from the stored fields must equal
 * Safe.getTransactionHash, and each signature must recover to a current owner.
 */
import { type Address, type Hex, encodeEventTopics, getAbiItem, getAddress, isAddress, isHex, recoverMessageAddress } from "viem";

import { isSupportedChain } from "../chains";
import { SAFE_ABI } from "../safeAbi";
import { type Call, assertSafeTxPolicy, buildSafeTx, safeTxHashes } from "../safe";
import { type CallJson, callFromJson, txFromJson, txToJson } from "../serialize";
import { type SignatureKind, normalizeSignature, recoverSafeSigner } from "../signatures";
import { cancelMessage, recoverCreator } from "../creator";
import { onchainTxHash, proposalState, readSafeState } from "../verify";
import { singleFlight, throwIfAbandoned, withDeadline } from "./context";
import { repository, serverClient } from "./env";
import { HttpError } from "./errors";
import type { ProposalRow, SignatureRow } from "./repository";

export { HttpError };

const MAX_CALLS = 100;
const MAX_DATA_BYTES = 64_000;
/** Open (not executed, nonce not used) proposals per Safe. */
const MAX_OPEN_PROPOSALS = 50;
const PAGE_MAX = 100;
/** A proposal nonce may be at most this far above the Safe nonce. */
const MAX_NONCE_AHEAD = 10n;
/** An unsigned proposal expires after this time and stops counting against the quota. */
export const UNSIGNED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOG_CHUNK = 5_000n;
const LOG_MAX_SPAN = 500_000n;

function parseChain(v: unknown): number {
  const n = Number(v);
  if (!Number.isInteger(n) || !isSupportedChain(n)) throw new HttpError(400, "unsupported chainId");
  return n;
}

function parseSafe(v: unknown): Address {
  if (typeof v !== "string" || !isAddress(v, { strict: false })) throw new HttpError(400, "invalid safe address");
  return getAddress(v);
}

function parseHash(v: unknown): Hex {
  if (typeof v !== "string" || !isHex(v) || v.length !== 66) throw new HttpError(400, "invalid hash");
  return v.toLowerCase() as Hex;
}

async function requireSafe141(chainId: number, safe: Address) {
  const client = serverClient(chainId);
  const code = await client.getCode({ address: safe });
  if (!code || code === "0x") throw new HttpError(400, "no contract at the Safe address");
  const state = await readSafeState(client, safe).catch(() => {
    throw new HttpError(400, "the address is not a Safe");
  });
  if (state.version !== "1.4.1") throw new HttpError(400, `Safe version ${state.version} is not 1.4.1`);
  return { client, state };
}

/** The stored tx fields, re-hashed and checked against the stored hash and the chain. */
async function checkedRow(row: ProposalRow) {
  const tx = txFromJson(row.tx);
  if (tx.nonce !== BigInt(row.nonce)) throw new HttpError(409, "stored nonce mismatch");
  assertSafeTxPolicy(row.chainId, tx);
  const hashes = safeTxHashes(row.chainId, row.safe as Address, tx);
  if (hashes.safeTxHash !== row.safeTxHash.toLowerCase()) throw new HttpError(409, "stored fields do not hash to the stored safeTxHash");
  const client = serverClient(row.chainId);
  const state = await readSafeState(client, row.safe as Address);
  const onchain = await onchainTxHash(client, row.safe as Address, tx, state.block);
  if (onchain !== hashes.safeTxHash) throw new HttpError(409, "safeTxHash differs from Safe.getTransactionHash on chain");
  return { tx, hashes, client, state };
}

export async function createProposal(body: Record<string, unknown>): Promise<{ safeTxHash: Hex; created: boolean }> {
  const chainId = parseChain(body.chainId);
  const safe = parseSafe(body.safe);
  if (!Array.isArray(body.calls) || body.calls.length === 0 || body.calls.length > MAX_CALLS)
    throw new HttpError(400, `calls must be a list of 1 to ${MAX_CALLS} calls`);
  let calls: Call[];
  try {
    calls = (body.calls as CallJson[]).map(callFromJson);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  if (calls.some((c) => (c.data.length - 2) / 2 > MAX_DATA_BYTES)) throw new HttpError(400, "call data too large");
  const title = typeof body.title === "string" ? body.title.slice(0, 200) : "";
  const createdBy =
    typeof body.createdBy === "string" && isAddress(body.createdBy, { strict: false }) ? getAddress(body.createdBy) : "unknown";
  const creatorSignature = typeof body.creatorSignature === "string" && isHex(body.creatorSignature) ? body.creatorSignature : null;
  if (creatorSignature && createdBy === "unknown") throw new HttpError(400, "creatorSignature needs createdBy");

  const { client, state } = await requireSafe141(chainId, safe);
  let nonce = state.nonce;
  if (body.nonce !== undefined && body.nonce !== null && body.nonce !== "") {
    if (!/^[0-9]{1,20}$/.test(String(body.nonce))) throw new HttpError(400, "invalid nonce");
    nonce = BigInt(String(body.nonce));
  }
  if (nonce < state.nonce) throw new HttpError(400, `nonce ${nonce} is already used: the Safe nonce is ${state.nonce}`);
  if (nonce > state.nonce + MAX_NONCE_AHEAD)
    throw new HttpError(400, `nonce ${nonce} is more than ${MAX_NONCE_AHEAD} above the Safe nonce ${state.nonce}`);

  const tx = buildSafeTx(chainId, calls, nonce);
  assertSafeTxPolicy(chainId, tx);
  const { safeTxHash } = safeTxHashes(chainId, safe, tx);
  const onchain = await onchainTxHash(client, safe, tx, state.block);
  if (onchain !== safeTxHash) throw new HttpError(500, "local safeTxHash differs from Safe.getTransactionHash");
  if (creatorSignature && (await recoverCreator(chainId, safe, safeTxHash, creatorSignature)) !== createdBy)
    throw new HttpError(400, "creatorSignature does not recover to createdBy for this chain, Safe and safeTxHash");
  const now = Date.now();
  const r = await repository().insertProposalWithQuota(
    {
    safeTxHash,
    chainId,
    safe,
    nonce: nonce.toString(),
    tx: txToJson(tx),
    title,
    createdBy,
    creatorSignature,
    createdAt: now,
    createdBlock: state.block.toString(),
    executedTxHash: null,
    executedBlock: null,
    cancelledAt: null,
    cancelledBy: null,
    },
    { minNonce: state.nonce, max: MAX_OPEN_PROPOSALS, expiredBefore: now - UNSIGNED_TTL_MS },
  );
  if (r === "quota") throw new HttpError(429, `this Safe has ${MAX_OPEN_PROPOSALS} open proposals: execute or cancel some first`);

  return { safeTxHash, created: r === "inserted" };
}

export async function addSignature(hashIn: unknown, body: Record<string, unknown>) {
  const hash = parseHash(hashIn);
  const row = await repository().getProposal(hash);
  if (!row) throw new HttpError(404, "no such proposal");
  const kind: SignatureKind = body.kind === "eth_sign" ? "eth_sign" : "eip712";
  if (body.kind !== undefined && body.kind !== "eip712" && body.kind !== "eth_sign") throw new HttpError(400, "invalid kind");
  if (typeof body.signature !== "string" || !isHex(body.signature)) throw new HttpError(400, "signature must be hex");

  if (row.cancelledAt !== null) throw new HttpError(409, "the proposal is cancelled");
  const { hashes, client, state } = await checkedRow(row);
  if (state.nonce > BigInt(row.nonce)) throw new HttpError(409, `nonce ${row.nonce} is already used on chain`);
  if (isExpired(row, (await repository().listSignatures(hash)).length)) throw new HttpError(409, "the proposal expired without signatures");

  let signature: Hex;
  let signer: Address;
  try {
    signature = normalizeSignature(body.signature, kind);
    signer = await recoverSafeSigner(hashes.safeTxHash, signature);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
  if (typeof body.signer === "string" && body.signer.toLowerCase() !== signer.toLowerCase())
    throw new HttpError(400, "the signature does not recover to the given signer (wrong hash or wrong account)");
  const isOwner = await client.readContract({
    address: row.safe as Address,
    abi: SAFE_ABI,
    functionName: "isOwner",
    args: [signer],
    blockNumber: state.block,
  });
  if (!isOwner) throw new HttpError(403, `${signer} is not an owner of the Safe`);

  const r = await repository().insertSignature({ safeTxHash: hash, signer, signature, kind, createdAt: Date.now() });
  if (r === "duplicate") throw new HttpError(409, `${signer} has already signed`);
  return { signer, signature, kind };
}

function isExpired(row: ProposalRow, signatures: number, now = Date.now()): boolean {
  return !row.executedTxHash && signatures === 0 && row.createdAt < now - UNSIGNED_TTL_MS;
}

/** The app state: cancelled and expired come from this server, the rest from the chain. */
function appState(row: ProposalRow, signatures: number, chain: Parameters<typeof proposalState>[0]) {
  const s = proposalState(chain);
  if (s === "executed" || s === "stale") return s;
  if (row.cancelledAt !== null) return "cancelled";
  if (isExpired(row, signatures)) return "expired";
  return s;
}

/**
 * Cancels a proposal in this app: it stops new signatures and frees its quota slot. Signed by
 * a current owner, or by the creator when the creator signed the proposal. It does not
 * invalidate signatures that exist: only a Safe transaction at the same nonce does that.
 */
export async function cancelProposal(hashIn: unknown, body: Record<string, unknown>) {
  const hash = parseHash(hashIn);
  const row = await repository().getProposal(hash);
  if (!row) throw new HttpError(404, "no such proposal");
  if (row.executedTxHash) throw new HttpError(409, "the proposal is executed");
  if (row.cancelledAt !== null) return { cancelledBy: row.cancelledBy, cancelledAt: row.cancelledAt };
  if (typeof body.signature !== "string" || !isHex(body.signature) || body.signature.length !== 132)
    throw new HttpError(400, "signature must be 65 bytes of hex");
  const message = cancelMessage(row.chainId, row.safe as Address, hash);
  let signer: Address;
  try {
    signer = await recoverMessageAddress({ message, signature: body.signature });
  } catch {
    throw new HttpError(400, "invalid signature");
  }
  if (typeof body.signer === "string" && body.signer.toLowerCase() !== signer.toLowerCase())
    throw new HttpError(400, "the signature does not recover to the given signer");
  const creatorOk = row.creatorSignature !== null && getAddress(row.createdBy) === signer;
  if (!creatorOk) {
    const isOwner = await serverClient(row.chainId).readContract({ address: row.safe as Address, abi: SAFE_ABI, functionName: "isOwner", args: [signer] });
    if (!isOwner) throw new HttpError(403, `${signer} is not an owner and not the verified creator`);
  }
  const at = Date.now();
  await repository().markCancelled(hash, signer, at);
  return { cancelledBy: signer, cancelledAt: at };
}

const EXECUTION_SUCCESS_EVENT = getAbiItem({ abi: SAFE_ABI, name: "ExecutionSuccess" });
const EXECUTION_SUCCESS = encodeEventTopics({ abi: SAFE_ABI, eventName: "ExecutionSuccess" })[0];

/** Records an execution only if the receipt has the Safe's ExecutionSuccess event for this hash. */
export async function recordExecution(hashIn: unknown, body: Record<string, unknown>) {
  const hash = parseHash(hashIn);
  const txHash = parseHash(body.txHash);
  const row = await repository().getProposal(hash);
  if (!row) throw new HttpError(404, "no such proposal");
  const receipt = await serverClient(row.chainId)
    .getTransactionReceipt({ hash: txHash })
    .catch(() => {
      throw new HttpError(400, "no receipt for that transaction");
    });
  const hit = receipt.logs.some(
    (l) =>
      l.address.toLowerCase() === row.safe.toLowerCase() &&
      l.topics[0] === EXECUTION_SUCCESS &&
      l.topics[1]?.toLowerCase() === hash,
  );
  if (!hit) throw new HttpError(400, "the transaction did not execute this proposal");
  await repository().markExecuted(hash, txHash, receipt.blockNumber.toString());
  return { executedTxHash: txHash, executedBlock: receipt.blockNumber.toString() };
}

/** Last block scanned per proposal, so each block range is searched once per process. */
const scannedTo = new Map<string, bigint>();

const scans = singleFlight<boolean>();

/**
 * Finds ExecutionSuccess(hash) on chain after the nonce moved. Parallel calls share one scan. The
 * scan has its own deadline, so one client that leaves does not fail the others.
 */
function findExecution(row: ProposalRow, latest: bigint): Promise<boolean> {
  return scans(row.safeTxHash, () => withDeadline(() => scanExecution(row, latest)));
}

async function scanExecution(row: ProposalRow, latest: bigint): Promise<boolean> {
  const client = serverClient(row.chainId);
  const from = scannedTo.get(row.safeTxHash) ?? BigInt(row.createdBlock);
  if (from > latest) return false;
  const end = latest - from > LOG_MAX_SPAN ? from + LOG_MAX_SPAN : latest;
  for (let a = from; a <= end; a += LOG_CHUNK) {
    throwIfAbandoned();
    const b = a + LOG_CHUNK - 1n > end ? end : a + LOG_CHUNK - 1n;
    const logs = await client.getLogs({
      address: row.safe as Address,
      event: EXECUTION_SUCCESS_EVENT,
      args: { txHash: row.safeTxHash as Hex },
      fromBlock: a,
      toBlock: b,
    });
    if (logs.length > 0) {
      await repository().markExecuted(row.safeTxHash, logs[0].transactionHash!, logs[0].blockNumber!.toString());
      return true;
    }
    scannedTo.set(row.safeTxHash, b + 1n);
  }
  return false;
}

export async function getProposal(hashIn: unknown) {
  const hash = parseHash(hashIn);
  let row = await repository().getProposal(hash);
  if (!row) throw new HttpError(404, "no such proposal");
  const signatures = await repository().listSignatures(hash);
  const state = await readSafeState(serverClient(row.chainId), row.safe as Address);
  if (!row.executedTxHash && state.nonce > BigInt(row.nonce)) {
    if (await findExecution(row, state.block)) row = (await repository().getProposal(hash))!;
  }
  return {
    proposal: row,
    signatures: signatures.map(sigView),
    chain: { nonce: state.nonce.toString(), threshold: state.threshold.toString(), block: state.block.toString() },
    state: appState(row, signatures.length, {
      nonce: BigInt(row.nonce),
      chainNonce: state.nonce,
      executed: !!row.executedTxHash,
      confirmations: signatures.length,
      threshold: state.threshold,
    }),
  };
}

function sigView(s: SignatureRow) {
  return { signer: s.signer, signature: s.signature, kind: s.kind, createdAt: s.createdAt };
}

export async function listProposals(chainIdIn: unknown, safeIn: unknown, limitIn: unknown, offsetIn: unknown) {
  const chainId = parseChain(chainIdIn);
  const safe = parseSafe(safeIn);
  const limit = Math.min(PAGE_MAX, Math.max(1, Math.floor(Number(limitIn)) || 25));
  const offset = Math.max(0, Math.floor(Number(offsetIn)) || 0);
  const rows = await repository().listProposals(chainId, safe, limit + 1, offset);
  const state = await readSafeState(serverClient(chainId), safe);
  const items = [];
  // One row at a time: a row can scan logs, and the RPC bound is shared with other requests.
  for (let row of rows.slice(0, limit)) {
    if (!row.executedTxHash && state.nonce > BigInt(row.nonce) && (await findExecution(row, state.block)))
      row = (await repository().getProposal(row.safeTxHash))!;
    const sigs = await repository().listSignatures(row.safeTxHash);
    items.push({
      safeTxHash: row.safeTxHash,
      nonce: row.nonce,
      title: row.title,
      createdBy: row.createdBy,
      creatorSigned: row.creatorSignature !== null,
      createdAt: row.createdAt,
      signatures: sigs.length,
      state: appState(row, sigs.length, {
        nonce: BigInt(row.nonce),
        chainNonce: state.nonce,
        executed: !!row.executedTxHash,
        confirmations: sigs.length,
        threshold: state.threshold,
      }),
    });
  }
  return { items, nextOffset: rows.length > limit ? offset + limit : null };
}
