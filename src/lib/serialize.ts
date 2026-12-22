import { type Address, type Hex, getAddress, isAddress, isHex } from "viem";

import type { Call, SafeTx } from "./safe";

/** SafeTx with decimal strings for the uint256 fields, as it travels in JSON and is stored. */
export interface SafeTxJson {
  to: string;
  value: string;
  data: string;
  operation: number;
  safeTxGas: string;
  baseGas: string;
  gasPrice: string;
  gasToken: string;
  refundReceiver: string;
  nonce: string;
}

const UINT = /^(0|[1-9][0-9]{0,77})$/;

function uint(v: string, name: string): bigint {
  if (typeof v !== "string" || !UINT.test(v)) throw new Error(`${name} must be a decimal uint`);
  return BigInt(v);
}

function addr(v: string, name: string): Address {
  if (typeof v !== "string" || !isAddress(v, { strict: false })) throw new Error(`${name} must be an address`);
  return getAddress(v);
}

export function txToJson(tx: SafeTx): SafeTxJson {
  return {
    to: tx.to,
    value: tx.value.toString(),
    data: tx.data,
    operation: tx.operation,
    safeTxGas: tx.safeTxGas.toString(),
    baseGas: tx.baseGas.toString(),
    gasPrice: tx.gasPrice.toString(),
    gasToken: tx.gasToken,
    refundReceiver: tx.refundReceiver,
    nonce: tx.nonce.toString(),
  };
}

export function txFromJson(j: SafeTxJson): SafeTx {
  if (j.operation !== 0 && j.operation !== 1) throw new Error("operation must be 0 or 1");
  if (typeof j.data !== "string" || !isHex(j.data) || j.data.length % 2 !== 0) throw new Error("data must be hex");
  return {
    to: addr(j.to, "to"),
    value: uint(j.value, "value"),
    data: j.data.toLowerCase() as Hex,
    operation: j.operation,
    safeTxGas: uint(j.safeTxGas, "safeTxGas"),
    baseGas: uint(j.baseGas, "baseGas"),
    gasPrice: uint(j.gasPrice, "gasPrice"),
    gasToken: addr(j.gasToken, "gasToken"),
    refundReceiver: addr(j.refundReceiver, "refundReceiver"),
    nonce: uint(j.nonce, "nonce"),
  };
}

export interface CallJson {
  to: string;
  value: string;
  data: string;
}

export function callFromJson(c: CallJson): Call {
  if (typeof c.data !== "string" || !isHex(c.data) || c.data.length % 2 !== 0) throw new Error("call data must be hex");
  return { to: addr(c.to, "call to"), value: uint(c.value, "call value"), data: c.data.toLowerCase() as Hex };
}

export function callToJson(c: Call): CallJson {
  return { to: c.to, value: c.value.toString(), data: c.data };
}
