/**
 * Human-readable decoded arguments: 1e18 mantissas as decimals and token amounts scaled by the
 * token's decimals, read on chain. A value that cannot be scaled stays raw and says so; the raw
 * value is always kept next to the readable one.
 */
import { type Address, type PublicClient, formatUnits, maxUint256, parseAbi } from "viem";

export type ArgKind =
  /** A 1e18-scaled fraction (collateral factor, reserve factor, fee). */
  | { kind: "mantissa" }
  /** An amount of the call target, an ERC20 (transfer, approve). */
  | { kind: "targetAmount" }
  /** Amounts of each market's underlying; the markets are arg `marketsArg` (caps). */
  | { kind: "underlyingAmounts"; marketsArg: number };

/** Argument kinds by signature and position. Anything not listed is shown raw. */
const KINDS: Record<string, Record<number, ArgKind>> = {
  "setCollateralFactor(address,uint256,uint256)": { 1: { kind: "mantissa" }, 2: { kind: "mantissa" } },
  "_setReserveFactor(uint256)": { 0: { kind: "mantissa" } },
  "setFlashLoanFeeMantissa(uint256,uint256)": { 0: { kind: "mantissa" }, 1: { kind: "mantissa" } },
  "setLiquidationIncentive(address,uint256)": { 1: { kind: "mantissa" } },
  "_setMarketSupplyCaps(address[],uint256[])": { 1: { kind: "underlyingAmounts", marketsArg: 0 } },
  "_setMarketBorrowCaps(address[],uint256[])": { 1: { kind: "underlyingAmounts", marketsArg: 0 } },
  "transfer(address,uint256)": { 1: { kind: "targetAmount" } },
  "approve(address,uint256)": { 1: { kind: "targetAmount" } },
  "transferFrom(address,address,uint256)": { 2: { kind: "targetAmount" } },
};

export function classifyArgs(signature: string): Record<number, ArgKind> {
  return KINDS[signature] ?? {};
}

/** Groups the integer part in threes: 1234.5 gives 1,234.5. */
function group(s: string): string {
  const [i, f] = s.split(".");
  const g = i.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return f ? `${g}.${f}` : g;
}

/** A 1e18 mantissa as an exact decimal: 2.5e17 gives 0.25. */
export function formatMantissa(v: bigint): string {
  return v === maxUint256 ? "max uint256" : formatUnits(v, 18);
}

/** An amount scaled by `decimals`, exact (never rounded), with grouped thousands. */
export function formatAmount(v: bigint, decimals: number): string {
  return v === maxUint256 ? "max uint256" : group(formatUnits(v, decimals));
}

/** On-chain reads the reader needs; failures throw. */
export interface DecimalsSource {
  underlying: (market: Address) => Promise<Address>;
  decimals: (token: Address) => Promise<number>;
}

export interface DecimalsReader {
  tokenDecimals: (token: Address) => Promise<number | null>;
  underlyingDecimals: (market: Address) => Promise<number | null>;
}

/**
 * Cached decimals reads. A success is kept; a failure gives null and is not kept, so a later
 * render (for example after the wallet switches chain) reads again. Decimals above 77 count as a
 * failure: no real token has them, and they would give a wrong number.
 */
export function createDecimalsReader(src: DecimalsSource): DecimalsReader {
  const cache = new Map<string, Promise<number | null>>();
  const cached = (key: string, read: () => Promise<number>) => {
    const hit = cache.get(key);
    if (hit) return hit;
    const p = read()
      .then((d) => {
        if (!Number.isInteger(d) || d < 0 || d > 77) throw new Error("bad decimals");
        return d;
      })
      .catch(() => {
        cache.delete(key);
        return null;
      });
    cache.set(key, p);
    return p;
  };
  const tokenDecimals = (token: Address) => cached(`t:${token.toLowerCase()}`, () => src.decimals(token));
  const underlyingDecimals = (market: Address) =>
    cached(`u:${market.toLowerCase()}`, async () => {
      const d = await tokenDecimals(await src.underlying(market));
      if (d === null) throw new Error("no decimals");
      return d;
    });
  return { tokenDecimals, underlyingDecimals };
}

const ERC20 = parseAbi(["function decimals() view returns (uint8)", "function underlying() view returns (address)"]);

/**
 * A DecimalsSource over a viem client, bound to `chainId`. viem does not check the chain on
 * eth_call, and an injected wallet can be on another chain, so each read checks the client's
 * chain before and after and fails on a mismatch.
 */
export function clientDecimalsSource(client: PublicClient, chainId: number): DecimalsSource {
  const onChain = async <T,>(read: () => Promise<T>): Promise<T> => {
    if ((await client.getChainId()) !== chainId) throw new Error("client on another chain");
    const v = await read();
    if ((await client.getChainId()) !== chainId) throw new Error("client changed chain");
    return v;
  };
  return {
    underlying: (market) => onChain(() => client.readContract({ address: market, abi: ERC20, functionName: "underlying" })),
    decimals: async (token) => Number(await onChain(() => client.readContract({ address: token, abi: ERC20, functionName: "decimals" }))),
  };
}

export interface HumanArg {
  text: string;
  note: string;
  raw: string;
}

const list = (xs: string[]) => `[${xs.join(", ")}]`;
const RAW_NOTE = "raw (decimals not read)";

/**
 * Readable forms of the classified arguments of one call, by position; null where an argument is
 * not classified or has an unexpected type.
 */
export async function humanizeArgs(signature: string, args: readonly unknown[], target: Address, reader: DecimalsReader): Promise<(HumanArg | null)[]> {
  const kinds = classifyArgs(signature);
  return Promise.all(
    args.map(async (a, i): Promise<HumanArg | null> => {
      const k = kinds[i];
      if (!k) return null;
      if (k.kind === "mantissa") {
        if (typeof a !== "bigint") return null;
        return { text: formatMantissa(a), note: "1e18 mantissa", raw: a.toString() };
      }
      if (k.kind === "targetAmount") {
        if (typeof a !== "bigint") return null;
        const d = await reader.tokenDecimals(target);
        if (d === null) return { text: a.toString(), note: RAW_NOTE, raw: a.toString() };
        return { text: formatAmount(a, d), note: `token units (${d} decimals)`, raw: a.toString() };
      }
      const markets = args[k.marketsArg];
      if (!Array.isArray(a) || !Array.isArray(markets) || a.length !== markets.length || !a.every((x) => typeof x === "bigint")) return null;
      const amounts = a as bigint[];
      const raw = list(amounts.map(String));
      const ds = await Promise.all((markets as Address[]).map((m) => reader.underlyingDecimals(m)));
      // All or nothing: a list with some scaled and some raw values would be easy to misread.
      if (ds.some((d) => d === null)) return { text: list(amounts.map(String)), note: RAW_NOTE, raw };
      const uniq = [...new Set(ds)];
      const note = `underlying units (${uniq.length === 1 ? uniq[0] : uniq.join("/")} decimals)`;
      return { text: list(amounts.map((v, j) => formatAmount(v, ds[j]!))), note, raw };
    }),
  );
}
