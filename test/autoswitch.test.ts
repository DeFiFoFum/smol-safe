import { describe, expect, it } from "vitest";

import { shouldAutoSwitch } from "../src/lib/autoSwitch";
import { FALLBACK_EXEC_COST_WEI, execCostEstimate, formatTao, gasWarning } from "../src/lib/gas";

const ACCOUNT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const base = { account: ACCOUNT, walletChain: 1, pageChain: 964, openRequests: 0, tried: false } as const;

describe("shouldAutoSwitch", () => {
  it("switches a connected wallet on the wrong chain", () => {
    expect(shouldAutoSwitch(base)).toBe(true);
  });
  it("does nothing on the right chain", () => {
    expect(shouldAutoSwitch({ ...base, walletChain: 964 })).toBe(false);
  });
  it("never switches while a signature or tx request is open", () => {
    expect(shouldAutoSwitch({ ...base, openRequests: 1 })).toBe(false);
  });
  it("tries at most once", () => {
    expect(shouldAutoSwitch({ ...base, tried: true })).toBe(false);
  });
  it("needs a connected account and a known wallet chain", () => {
    expect(shouldAutoSwitch({ ...base, account: null })).toBe(false);
    expect(shouldAutoSwitch({ ...base, walletChain: null })).toBe(false);
  });
});

describe("formatTao", () => {
  it.each([
    [0n, "0 TAO"],
    [10n ** 18n, "1 TAO"],
    [15n * 10n ** 17n, "1.5 TAO"],
    [1_234_567_891n * 10n ** 9n, "1.234567 TAO"],
    [123n * 10n ** 18n, "123 TAO"],
    [10n ** 12n, "0.000001 TAO"],
    [1n, "<0.000001 TAO"],
  ])("%s wei is %s", (wei, text) => {
    expect(formatTao(wei)).toBe(text);
  });
});

describe("execCostEstimate and gasWarning", () => {
  it("uses estimateGas x gasPrice when both are known", () => {
    expect(execCostEstimate(200_000n, 10n ** 10n)).toBe(2n * 10n ** 15n);
  });
  it("falls back to a conservative constant", () => {
    expect(execCostEstimate(null, null)).toBe(FALLBACK_EXEC_COST_WEI);
    expect(execCostEstimate(200_000n, null)).toBe(FALLBACK_EXEC_COST_WEI);
    expect(execCostEstimate(null, 10n ** 10n)).toBeGreaterThan(0n);
  });
  it("warns at 0 and below the estimate, not at or above it", () => {
    expect(gasWarning(0n, 1n)).toBe("empty");
    expect(gasWarning(999n, 1_000n)).toBe("low");
    expect(gasWarning(1_000n, 1_000n)).toBeNull();
    expect(gasWarning(10n ** 18n, FALLBACK_EXEC_COST_WEI)).toBeNull();
  });
});
