/** Proposal input formats: Safe Transaction Builder JSON and the smol-safe URL query. */
import { type AbiParameter, type Hex, encodeFunctionData, getAddress, isHex } from "viem";

import { type Call, checkCall } from "./safe";

interface BuilderInput {
  name?: string;
  type: string;
  internalType?: string;
  components?: BuilderInput[];
}

interface BuilderTx {
  to: string;
  value?: string | null;
  data?: string | null;
  contractMethod?: { name: string; inputs: BuilderInput[]; payable?: boolean } | null;
  contractInputsValues?: Record<string, string> | null;
}

export interface BuilderBatch {
  chainId?: string;
  meta?: { name?: string; description?: string };
  transactions: BuilderTx[];
}

/** Transaction Builder writes arrays as "[0xabc, 1]" with bare tokens; quote them for JSON. */
function parseArrayString(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return JSON.parse(raw.replace(/[^\[\],\s"]+/g, (t) => JSON.stringify(t)));
  }
}

function parseValue(type: string, raw: unknown): unknown {
  if (type.endsWith("]") || type.startsWith("tuple")) {
    const v = typeof raw === "string" ? parseArrayString(raw) : raw;
    if (!Array.isArray(v)) throw new Error(`expected an array for ${type}`);
    const inner = type.replace(/\[\d*\]$/, "");
    if (type.startsWith("tuple") && !type.endsWith("]")) return v;
    return v.map((x) => parseValue(inner, x));
  }
  if (type.startsWith("uint") || type.startsWith("int")) return BigInt(String(raw));
  if (type === "bool") {
    if (raw === true || raw === "true") return true;
    if (raw === false || raw === "false") return false;
    throw new Error(`invalid bool ${String(raw)}`);
  }
  if (type === "address") return getAddress(String(raw));
  return raw;
}

function encodeFromMethod(tx: BuilderTx): Hex {
  const m = tx.contractMethod!;
  const values = tx.contractInputsValues ?? {};
  const args = m.inputs.map((inp) => {
    if (!inp.name || !(inp.name in values)) throw new Error(`missing input ${inp.name} for ${m.name}`);
    return parseValue(inp.type, values[inp.name]);
  });
  const abi = [{ type: "function", name: m.name, inputs: m.inputs as AbiParameter[], outputs: [], stateMutability: "nonpayable" }];
  return encodeFunctionData({ abi, functionName: m.name, args });
}

/** The calls of a Transaction Builder batch. Raw `data` wins; else it is encoded from the method. */
export function parseBuilderBatch(json: unknown, expectedChainId?: number): { calls: Call[]; name?: string } {
  const b = json as BuilderBatch;
  if (!b || !Array.isArray(b.transactions) || b.transactions.length === 0)
    throw new Error("not a Transaction Builder batch: no transactions");
  if (expectedChainId !== undefined && b.chainId !== undefined && Number(b.chainId) !== expectedChainId)
    throw new Error(`batch is for chain ${b.chainId}, not ${expectedChainId}`);
  const calls = b.transactions.map((t, i) => {
    let data: Hex;
    if (t.data && t.data !== "0x") {
      if (!isHex(t.data)) throw new Error(`transaction ${i}: data is not hex`);
      data = t.data;
    } else if (t.contractMethod) {
      data = encodeFromMethod(t);
    } else {
      data = "0x";
    }
    return checkCall({ to: t.to as Hex, value: BigInt(t.value || "0"), data });
  });
  return { calls, name: b.meta?.name };
}

/** URL query: targets, calldatas, values (wei) joined by "|", and an optional nonce. */
export function parseProposalQuery(params: URLSearchParams): { calls: Call[]; nonce?: bigint } | null {
  const targets = params.get("targets")?.split("|");
  const calldatas = params.get("calldatas")?.split("|");
  const values = params.get("values")?.split("|");
  const nonce = params.get("nonce");
  if (!targets || !calldatas) return null;
  if (targets.length !== calldatas.length || (values && values.length !== targets.length))
    throw new Error("targets, calldatas and values must have the same length");
  const calls = targets.map((to, i) =>
    checkCall({ to: to as Hex, data: (calldatas[i] || "0x") as Hex, value: BigInt(values?.[i] || "0") }),
  );
  return { calls, nonce: nonce ? BigInt(nonce) : undefined };
}

export function proposalQuery(calls: Call[], nonce?: bigint): string {
  const p = new URLSearchParams({
    targets: calls.map((c) => c.to).join("|"),
    calldatas: calls.map((c) => c.data).join("|"),
    values: calls.map((c) => c.value.toString()).join("|"),
  });
  if (nonce !== undefined) p.set("nonce", nonce.toString());
  return p.toString();
}
