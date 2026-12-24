import { describe, expect, it } from "vitest";
import { maxUint256 } from "viem";

import { classifyArgs, clientDecimalsSource, createDecimalsReader, formatAmount, formatMantissa, humanizeArgs } from "../src/lib/humanize";

const MARKET_A = "0x00000000000000000000000000000000000000a1";
const MARKET_B = "0x00000000000000000000000000000000000000b1";
const UNDER_A = "0x00000000000000000000000000000000000000a2";
const UNDER_B = "0x00000000000000000000000000000000000000b2";
const TOKEN = "0x00000000000000000000000000000000000000c1";

describe("formatMantissa", () => {
  it.each([
    [25n * 10n ** 16n, "0.25"],
    [35n * 10n ** 16n, "0.35"],
    [11n * 10n ** 17n, "1.1"],
    [10n ** 18n, "1"],
    [0n, "0"],
    [1n, "0.000000000000000001"],
  ])("%s is %s", (v, s) => {
    expect(formatMantissa(v)).toBe(s);
  });
  it("max uint is shown as max, not a number", () => {
    expect(formatMantissa(maxUint256)).toBe("max uint256");
  });
});

describe("formatAmount", () => {
  it.each([
    [10n ** 18n, 18, "1"],
    [15n * 10n ** 17n, 18, "1.5"],
    // The live smoke-open SN4 supply cap in adapter shares (24 decimals).
    [65898738510609336287136848345n, 24, "65,898.738510609336287136848345"],
    [1_234_567_891n * 10n ** 18n, 24, "1,234.567891"],
    [2_500_000n, 6, "2.5"],
    [0n, 18, "0"],
    [123_456_789_012_345_678_901_234_567_890n, 18, "123,456,789,012.34567890123456789"],
  ])("%s with %s decimals is %s", (v, d, s) => {
    expect(formatAmount(v, d)).toBe(s);
  });
  it("max uint is unlimited", () => {
    expect(formatAmount(maxUint256, 18)).toBe("max uint256");
  });
});

describe("classifyArgs", () => {
  it("knows the mantissa params", () => {
    expect(classifyArgs("setCollateralFactor(address,uint256,uint256)")).toEqual({ 1: { kind: "mantissa" }, 2: { kind: "mantissa" } });
    expect(classifyArgs("_setReserveFactor(uint256)")).toEqual({ 0: { kind: "mantissa" } });
    expect(classifyArgs("setFlashLoanFeeMantissa(uint256,uint256)")).toEqual({ 0: { kind: "mantissa" }, 1: { kind: "mantissa" } });
    expect(classifyArgs("setLiquidationIncentive(address,uint256)")).toEqual({ 1: { kind: "mantissa" } });
  });
  it("knows the token amount params", () => {
    expect(classifyArgs("_setMarketSupplyCaps(address[],uint256[])")).toEqual({ 1: { kind: "underlyingAmounts", marketsArg: 0 } });
    expect(classifyArgs("_setMarketBorrowCaps(address[],uint256[])")).toEqual({ 1: { kind: "underlyingAmounts", marketsArg: 0 } });
    expect(classifyArgs("transfer(address,uint256)")).toEqual({ 1: { kind: "targetAmount" } });
    expect(classifyArgs("approve(address,uint256)")).toEqual({ 1: { kind: "targetAmount" } });
    expect(classifyArgs("transferFrom(address,address,uint256)")).toEqual({ 2: { kind: "targetAmount" } });
  });
  it("leaves other params raw", () => {
    expect(classifyArgs("changeThreshold(uint256)")).toEqual({});
    expect(classifyArgs("unknownThing(uint256)")).toEqual({});
  });
});

/** A fake chain: underlying() and decimals() answers, with a call log. */
function fakeChain(underlying: Record<string, string>, decimals: Record<string, number>) {
  const log: string[] = [];
  return {
    log,
    reader: createDecimalsReader({
      underlying: async (a) => {
        log.push(`underlying ${a}`);
        if (!underlying[a]) throw new Error("no underlying");
        return underlying[a] as `0x${string}`;
      },
      decimals: async (a) => {
        log.push(`decimals ${a}`);
        if (decimals[a] === undefined) throw new Error("no decimals");
        return decimals[a];
      },
    }),
  };
}

describe("humanizeArgs", () => {
  it("formats the smoke-open batch: CF, LT, a 24-decimal supply cap and an 18-decimal borrow cap", async () => {
    const { reader } = fakeChain({ [MARKET_A]: UNDER_A, [MARKET_B]: UNDER_B }, { [UNDER_A]: 24, [UNDER_B]: 18 });
    const cf = await humanizeArgs("setCollateralFactor(address,uint256,uint256)", [MARKET_A, 25n * 10n ** 16n, 35n * 10n ** 16n], TOKEN, reader);
    expect(cf[1]).toEqual({ text: "0.25", note: "1e18 mantissa", raw: "250000000000000000" });
    expect(cf[2]).toEqual({ text: "0.35", note: "1e18 mantissa", raw: "350000000000000000" });
    expect(cf[0]).toBeNull();
    const sup = await humanizeArgs("_setMarketSupplyCaps(address[],uint256[])", [[MARKET_A], [65898738510609336287136848345n]], TOKEN, reader);
    expect(sup[1]).toEqual({ text: "[65,898.738510609336287136848345]", note: "underlying units (24 decimals)", raw: "[65898738510609336287136848345]" });
    const bor = await humanizeArgs("_setMarketBorrowCaps(address[],uint256[])", [[MARKET_B], [10n ** 18n]], TOKEN, reader);
    expect(bor[1]).toEqual({ text: "[1]", note: "underlying units (18 decimals)", raw: "[1000000000000000000]" });
  });

  it("scales a transfer by the target token's decimals", async () => {
    const { reader } = fakeChain({}, { [TOKEN]: 6 });
    const t = await humanizeArgs("transfer(address,uint256)", [MARKET_A, 2_500_000n], TOKEN, reader);
    expect(t[1]).toEqual({ text: "2.5", note: "token units (6 decimals)", raw: "2500000" });
  });

  it("a failed read keeps the raw value with a raw label, never a guessed number", async () => {
    const { reader } = fakeChain({ [MARKET_A]: UNDER_A }, {});
    const sup = await humanizeArgs("_setMarketSupplyCaps(address[],uint256[])", [[MARKET_A, MARKET_B], [5n, 6n]], TOKEN, reader);
    expect(sup[1]).toEqual({ text: "[5, 6]", note: "raw (decimals not read)", raw: "[5, 6]" });
    const t = await humanizeArgs("transfer(address,uint256)", [MARKET_A, 7n], TOKEN, reader);
    expect(t[1]).toEqual({ text: "7", note: "raw (decimals not read)", raw: "7" });
  });

  it("mixed markets: one unreadable market makes the whole cap list raw", async () => {
    const { reader } = fakeChain({ [MARKET_A]: UNDER_A }, { [UNDER_A]: 18 });
    const sup = await humanizeArgs("_setMarketSupplyCaps(address[],uint256[])", [[MARKET_A, MARKET_B], [10n ** 18n, 6n]], TOKEN, reader);
    expect(sup[1]?.note).toMatch(/^raw/);
  });

  it("caches successful reads and retries failed ones", async () => {
    const { reader, log } = fakeChain({ [MARKET_A]: UNDER_A }, { [UNDER_A]: 24 });
    await reader.underlyingDecimals(MARKET_A);
    await reader.underlyingDecimals(MARKET_A);
    expect(log).toEqual([`underlying ${MARKET_A}`, `decimals ${UNDER_A}`]);
    await reader.tokenDecimals(TOKEN);
    await reader.tokenDecimals(TOKEN);
    expect(log.filter((l) => l === `decimals ${TOKEN}`)).toHaveLength(2);
  });

  it("a client on another chain fails the read instead of giving that chain's decimals", async () => {
    let chain = 945;
    const fake = {
      getChainId: async () => chain,
      readContract: async () => 6,
    } as unknown as Parameters<typeof clientDecimalsSource>[0];
    expect(await createDecimalsReader(clientDecimalsSource(fake, 964)).tokenDecimals(TOKEN)).toBeNull();
    chain = 964;
    expect(await createDecimalsReader(clientDecimalsSource(fake, 964)).tokenDecimals(TOKEN)).toBe(6);
    // The chain changes during the read: fail, and do not cache.
    let calls = 0;
    const moving = {
      getChainId: async () => (calls++ === 0 ? 964 : 945),
      readContract: async () => 6,
    } as unknown as Parameters<typeof clientDecimalsSource>[0];
    expect(await createDecimalsReader(clientDecimalsSource(moving, 964)).tokenDecimals(TOKEN)).toBeNull();
  });

  it("decimals out of range are treated as a failed read", async () => {
    const { reader } = fakeChain({}, { [TOKEN]: 99 });
    expect(await reader.tokenDecimals(TOKEN)).toBeNull();
  });
});
