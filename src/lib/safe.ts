/**
 * Safe v1.4.1 transaction model: build, hash, encode and decode. Pure functions, no I/O.
 * The browser and the server use the same code, and each side recomputes the hash itself.
 */
import {
  type Address,
  type Hex,
  concatHex,
  decodeFunctionData,
  encodeFunctionData,
  encodePacked,
  getAddress,
  hashDomain,
  hashStruct,
  hashTypedData,
  isAddress,
  isHex,
  keccak256,
  pad,
  size,
  sliceHex,
  zeroAddress,
} from "viem";

import { chainConfig } from "./chains";

export interface Call {
  to: Address;
  value: bigint;
  data: Hex;
}

export interface SafeTx {
  to: Address;
  value: bigint;
  data: Hex;
  operation: 0 | 1;
  safeTxGas: bigint;
  baseGas: bigint;
  gasPrice: bigint;
  gasToken: Address;
  refundReceiver: Address;
  nonce: bigint;
}

export const SAFE_TX_TYPES = {
  SafeTx: [
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "data", type: "bytes" },
    { name: "operation", type: "uint8" },
    { name: "safeTxGas", type: "uint256" },
    { name: "baseGas", type: "uint256" },
    { name: "gasPrice", type: "uint256" },
    { name: "gasToken", type: "address" },
    { name: "refundReceiver", type: "address" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

const DOMAIN_TYPES = {
  EIP712Domain: [
    { name: "chainId", type: "uint256" },
    { name: "verifyingContract", type: "address" },
  ],
} as const;

export const MULTISEND_ABI = [
  {
    type: "function",
    name: "multiSend",
    stateMutability: "payable",
    inputs: [{ name: "transactions", type: "bytes" }],
    outputs: [],
  },
] as const;

export function checkCall(c: Call): Call {
  if (!isAddress(c.to, { strict: false })) throw new Error(`invalid call target ${c.to}`);
  if (!isHex(c.data) || (c.data.length - 2) % 2 !== 0) throw new Error(`invalid call data for ${c.to}`);
  if (c.value < 0n) throw new Error("negative call value");
  return { to: getAddress(c.to), value: c.value, data: c.data.toLowerCase() as Hex };
}

/** MultiSend packed encoding: operation (1), to (20), value (32), data length (32), data. */
export function encodeMultiSend(calls: Call[]): Hex {
  const packed = calls.map((c) =>
    encodePacked(["uint8", "address", "uint256", "uint256", "bytes"], [0, c.to, c.value, BigInt(size(c.data)), c.data]),
  );
  return encodeFunctionData({ abi: MULTISEND_ABI, functionName: "multiSend", args: [concatHex(packed)] });
}

/** Inverse of encodeMultiSend. Throws on any inner delegatecall or trailing bytes. */
export function decodeMultiSend(data: Hex): Call[] {
  const { args } = decodeFunctionData({ abi: MULTISEND_ABI, data });
  const buf = args[0];
  const n = size(buf);
  const calls: Call[] = [];
  let o = 0;
  while (o < n) {
    if (o + 85 > n) throw new Error("truncated multiSend entry");
    const op = Number(BigInt(sliceHex(buf, o, o + 1)));
    if (op !== 0) throw new Error("multiSend entry is not a CALL");
    const to = getAddress(sliceHex(buf, o + 1, o + 21));
    const value = BigInt(sliceHex(buf, o + 21, o + 53));
    const len = Number(BigInt(sliceHex(buf, o + 53, o + 85)));
    if (o + 85 + len > n) throw new Error("truncated multiSend data");
    const d = len === 0 ? "0x" : sliceHex(buf, o + 85, o + 85 + len);
    calls.push({ to, value, data: d.toLowerCase() as Hex });
    o += 85 + len;
  }
  return calls;
}

/**
 * The Safe transaction for `calls` at `nonce`, with no gas refund.
 * One call is sent as itself (operation 0). Several calls go through MultiSendCallOnly
 * (operation 1). This matches the Safe UI and the protocol-kit `onlyCalls: true` path.
 */
export function buildSafeTx(chainId: number, callsIn: Call[], nonce: bigint): SafeTx {
  if (callsIn.length === 0) throw new Error("no calls");
  if (nonce < 0n) throw new Error("negative nonce");
  const calls = callsIn.map(checkCall);
  const base = {
    safeTxGas: 0n,
    baseGas: 0n,
    gasPrice: 0n,
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce,
  };
  if (calls.length === 1) return { ...calls[0], operation: 0, ...base };
  return {
    to: chainConfig(chainId).safe.multiSendCallOnly,
    value: 0n,
    data: encodeMultiSend(calls),
    operation: 1,
    ...base,
  };
}

/**
 * Rules this app enforces on any Safe transaction before it hashes, signs or executes it.
 * A delegatecall runs foreign code with the Safe's storage, so the only allowed target
 * is MultiSendCallOnly. No gas refund fields, so a relayer cannot drain the Safe.
 */
export function assertSafeTxPolicy(chainId: number, tx: SafeTx): void {
  if (tx.operation === 1) {
    if (getAddress(tx.to) !== getAddress(chainConfig(chainId).safe.multiSendCallOnly))
      throw new Error("delegatecall is allowed only to MultiSendCallOnly");
    if (tx.value !== 0n) throw new Error("a delegatecall must have value 0");
    decodeMultiSend(tx.data);
  } else if (tx.operation !== 0) {
    throw new Error("invalid operation");
  }
  if (tx.safeTxGas !== 0n || tx.baseGas !== 0n || tx.gasPrice !== 0n)
    throw new Error("safeTxGas, baseGas and gasPrice must be 0");
  if (tx.gasToken !== zeroAddress || tx.refundReceiver !== zeroAddress)
    throw new Error("gasToken and refundReceiver must be the zero address");
}

/** The calls a Safe transaction makes, as this app shows them. */
export function callsOf(tx: SafeTx): Call[] {
  if (tx.operation === 1) return decodeMultiSend(tx.data);
  return [{ to: tx.to, value: tx.value, data: tx.data }];
}

export function safeDomain(chainId: number, safe: Address) {
  return { chainId, verifyingContract: getAddress(safe) } as const;
}

export interface SafeTxHashes {
  domainHash: Hex;
  messageHash: Hex;
  safeTxHash: Hex;
}

/**
 * The EIP-712 hashes. A Ledger in blind signing shows domainHash and messageHash;
 * safeTxHash = keccak256(0x1901 || domainHash || messageHash).
 */
export function safeTxHashes(chainId: number, safe: Address, tx: SafeTx): SafeTxHashes {
  const domain = safeDomain(chainId, safe);
  const domainHash = hashDomain({ domain: { ...domain, chainId: BigInt(chainId) }, types: DOMAIN_TYPES });
  const messageHash = hashStruct({ data: tx, primaryType: "SafeTx", types: SAFE_TX_TYPES });
  const safeTxHash = keccak256(concatHex(["0x1901", domainHash, messageHash]));
  const viaViem = hashTypedData({ domain, types: SAFE_TX_TYPES, primaryType: "SafeTx", message: tx });
  if (viaViem !== safeTxHash) throw new Error("internal EIP-712 hash mismatch");
  return { domainHash, messageHash, safeTxHash };
}

/** The typed data a wallet signs with eth_signTypedData_v4. */
export function safeTxTypedData(chainId: number, safe: Address, tx: SafeTx) {
  return {
    domain: safeDomain(chainId, safe),
    types: SAFE_TX_TYPES,
    primaryType: "SafeTx" as const,
    message: tx,
  };
}

/** The 10 arguments of Safe.getTransactionHash and the first 9 of execTransaction. */
export function safeTxArgs(tx: SafeTx) {
  return [
    tx.to,
    tx.value,
    tx.data,
    tx.operation,
    tx.safeTxGas,
    tx.baseGas,
    tx.gasPrice,
    tx.gasToken,
    tx.refundReceiver,
  ] as const;
}

/** A pre-validated signature entry (v = 1): r is the owner, s is 0. */
export function approvedHashSignature(owner: Address): Hex {
  return concatHex([pad(getAddress(owner), { size: 32 }), pad("0x", { size: 32 }), "0x01"]).toLowerCase() as Hex;
}

export interface SignatureEntry {
  signer: Address;
  data: Hex;
}

/**
 * The execTransaction `signatures` bytes: one 65-byte entry per owner, sorted by owner
 * address ascending, as Safe.checkNSignatures requires (strictly increasing owners).
 */
export function buildSignatureBytes(entries: SignatureEntry[]): Hex {
  const sorted = [...entries].sort((a, b) => {
    const x = BigInt(a.signer);
    const y = BigInt(b.signer);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  for (let i = 1; i < sorted.length; i++) {
    if (BigInt(sorted[i].signer) === BigInt(sorted[i - 1].signer)) throw new Error("duplicate signer");
  }
  for (const e of sorted) if (size(e.data) !== 65) throw new Error("each signature must be 65 bytes");
  return sorted.length === 0 ? "0x" : concatHex(sorted.map((e) => e.data));
}

/** True if every field, the nonce included, is equal. */
export function sameSafeTx(a: SafeTx, b: SafeTx): boolean {
  return (
    getAddress(a.to) === getAddress(b.to) &&
    a.value === b.value &&
    a.data.toLowerCase() === b.data.toLowerCase() &&
    a.operation === b.operation &&
    a.safeTxGas === b.safeTxGas &&
    a.baseGas === b.baseGas &&
    a.gasPrice === b.gasPrice &&
    getAddress(a.gasToken) === getAddress(b.gasToken) &&
    getAddress(a.refundReceiver) === getAddress(b.refundReceiver) &&
    a.nonce === b.nonce
  );
}
