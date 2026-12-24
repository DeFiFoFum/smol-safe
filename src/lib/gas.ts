import { formatEther } from "viem";

/** Gas assumed for execTransaction when it cannot be estimated (a batch can use this much). */
export const FALLBACK_EXEC_GAS = 1_000_000n;
/** Cost assumed when neither gas nor gas price is known: 0.01 TAO. */
export const FALLBACK_EXEC_COST_WEI = 10n ** 16n;

/** Execution cost: estimateGas x gasPrice, else fallback gas x gasPrice, else a constant. */
export function execCostEstimate(gas: bigint | null, gasPrice: bigint | null): bigint {
  if (gasPrice === null) return FALLBACK_EXEC_COST_WEI;
  return (gas ?? FALLBACK_EXEC_GAS) * gasPrice;
}

/** "empty" at 0, "low" below the estimate, else null. A hint only: it never blocks an action. */
export function gasWarning(balance: bigint, estimate: bigint): "empty" | "low" | null {
  if (balance === 0n) return "empty";
  return balance < estimate ? "low" : null;
}

/** Wei as TAO, cut (not rounded) to 6 decimals, without trailing zeros. */
export function formatTao(wei: bigint): string {
  if (wei > 0n && wei < 10n ** 12n) return "<0.000001 TAO";
  const [whole, frac = ""] = formatEther(wei).split(".");
  const cut = frac.slice(0, 6).replace(/0+$/, "");
  return `${whole}${cut ? `.${cut}` : ""} TAO`;
}
