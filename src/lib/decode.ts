/**
 * Best-effort calldata decoding for display. A result is shown only if the decoded
 * arguments encode back to the exact same calldata. The raw data is always shown too.
 */
import { type AbiFunction, type Hex, decodeFunctionData, encodeFunctionData, parseAbiItem, toFunctionSelector } from "viem";

const KNOWN = [
  // Safe owner management
  "addOwnerWithThreshold(address,uint256)",
  "removeOwner(address,address,uint256)",
  "swapOwner(address,address,address)",
  "changeThreshold(uint256)",
  "enableModule(address)",
  "disableModule(address,address)",
  "setGuard(address)",
  "setFallbackHandler(address)",
  "approveHash(bytes32)",
  // ERC20
  "transfer(address,uint256)",
  "approve(address,uint256)",
  "transferFrom(address,address,uint256)",
  // Ownable and AccessControl
  "transferOwnership(address)",
  "acceptOwnership()",
  "grantRole(bytes32,address)",
  "revokeRole(bytes32,address)",
  // Compound and Venus style admin
  "_setPendingAdmin(address)",
  "_acceptAdmin()",
  "_supportMarket(address)",
  "_setPriceOracle(address)",
  "_setReserveFactor(uint256)",
  "_setMarketSupplyCaps(address[],uint256[])",
  "_setMarketBorrowCaps(address[],uint256[])",
  "_setActionsPaused(address[],uint8[],bool)",
  "setCollateralFactor(address,uint256,uint256)",
  "setFlashLoanEnabled(bool)",
  "setFlashLoanFeeMantissa(uint256,uint256)",
  "setWhiteListFlashLoanAccount(address,bool)",
  "setLiquidationIncentive(address,uint256)",
  "setOracle(address)",
  "upgradeTo(address)",
  "upgradeToAndCall(address,bytes)",
];

const known = new Map<string, string[]>();
for (const sig of KNOWN) {
  const sel = toFunctionSelector(`function ${sig}`);
  known.set(sel, [...(known.get(sel) ?? []), sig]);
}

export interface Decoded {
  signature: string;
  args: readonly unknown[];
  source: "built-in" | "4byte";
}

function tryDecode(sig: string, data: Hex): Decoded["args"] | null {
  try {
    const item = parseAbiItem(`function ${sig}`) as AbiFunction;
    const { args } = decodeFunctionData({ abi: [item], data });
    const back = encodeFunctionData({ abi: [item], functionName: item.name, args: (args ?? []) as unknown[] });
    return back.toLowerCase() === data.toLowerCase() ? (args ?? []) : null;
  } catch {
    return null;
  }
}

export function decodeKnown(data: Hex): Decoded | null {
  if (data.length < 10) return null;
  for (const sig of known.get(data.slice(0, 10).toLowerCase()) ?? []) {
    const args = tryDecode(sig, data);
    if (args) return { signature: sig, args, source: "built-in" };
  }
  return null;
}

/** 4byte.directory lookup. Every candidate must decode and re-encode to the same bytes. */
export async function decode4byte(data: Hex): Promise<Decoded[]> {
  if (data.length < 10) return [];
  const r = await fetch(`https://www.4byte.directory/api/v1/signatures/?hex_signature=${data.slice(0, 10)}`);
  if (!r.ok) return [];
  const j = (await r.json()) as { results?: { text_signature: string }[] };
  const out: Decoded[] = [];
  for (const { text_signature } of j.results ?? []) {
    const args = tryDecode(text_signature, data);
    if (args) out.push({ signature: text_signature, args, source: "4byte" });
  }
  return out;
}

export function formatArg(v: unknown): string {
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return `[${v.map(formatArg).join(", ")}]`;
  if (v && typeof v === "object") return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
  return String(v);
}
