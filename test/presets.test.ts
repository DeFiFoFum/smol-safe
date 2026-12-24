import { describe, expect, it } from "vitest";

import { MAX_PRESETS, parseSafePresets } from "../src/lib/presets";

// Public anvil test accounts, used here only as well-formed addresses.
const A = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const B = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

describe("parseSafePresets", () => {
  it("is empty without the var", () => {
    expect(parseSafePresets(undefined)).toEqual({ presets: [], errors: [] });
    expect(parseSafePresets("")).toEqual({ presets: [], errors: [] });
    expect(parseSafePresets("  ")).toEqual({ presets: [], errors: [] });
  });

  it("parses chainId:address:label entries in order", () => {
    expect(parseSafePresets(`964:${A}:SECURE,945:${B}:Test ops`)).toEqual({
      presets: [
        { chainId: 964, address: A, label: "SECURE" },
        { chainId: 945, address: B, label: "Test ops" },
      ],
      errors: [],
    });
  });

  it("trims spaces, skips empty entries and checksums a lower-case address", () => {
    const r = parseSafePresets(` 964 : ${A.toLowerCase()} : GENERAL ,, ,`);
    expect(r).toEqual({ presets: [{ chainId: 964, address: A, label: "GENERAL" }], errors: [] });
  });

  it("accepts an all upper-case hex address", () => {
    const r = parseSafePresets(`964:0x${A.slice(2).toUpperCase()}:X`);
    expect(r.presets).toEqual([{ chainId: 964, address: A, label: "X" }]);
  });

  it.each([
    ["too few parts", `964:${A}`],
    ["too many parts", `964:${A}:X:Y`],
    ["no chain id", `:${A}:X`],
    ["chain id not a number", `main:${A}:X`],
    ["negative chain id", `-964:${A}:X`],
    ["decimal chain id", `964.0:${A}:X`],
    ["hex chain id", `0x3c4:${A}:X`],
    ["unsupported chain", `1:${A}:X`],
    ["short address", "964:0x1234:X"],
    ["long address", `964:${A}00:X`],
    ["no 0x", `964:${A.slice(2)}:X`],
    ["non-hex address", `964:0x${"g".repeat(40)}:X`],
    ["bad checksum", `964:${A.slice(0, -1)}c:X`],
    ["empty label", `964:${A}:`],
    ["blank label", `964:${A}:   `],
    ["label too long", `964:${A}:${"x".repeat(65)}`],
    ["control char in label", `964:${A}:a\u0007b`],
  ])("skips and reports a bad entry: %s", (_name, entry) => {
    const r = parseSafePresets(`${entry},964:${B}:OK`);
    expect(r.presets).toEqual([{ chainId: 964, address: B, label: "OK" }]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/^SAFES entry 1: /);
  });

  it("reports a duplicate Safe and keeps the first", () => {
    const r = parseSafePresets(`964:${A}:ONE,964:${A.toLowerCase()}:TWO,945:${A}:TESTNET`);
    expect(r.presets.map((p) => p.label)).toEqual(["ONE", "TESTNET"]);
    expect(r.errors).toEqual([expect.stringMatching(/^SAFES entry 2: duplicate/)]);
  });

  it("caps the number of entries", () => {
    const raw = Array.from({ length: MAX_PRESETS + 3 }, (_, i) => `964:0x${(i + 1).toString(16).padStart(40, "0")}:S${i}`).join(",");
    const r = parseSafePresets(raw);
    expect(r.presets).toHaveLength(MAX_PRESETS);
    expect(r.errors).toEqual([expect.stringMatching(/more than/)]);
  });

  it("never throws on arbitrary input", () => {
    for (const raw of ["::", ",,,", ":::::", "\u0000", "964:0x:x", "%%%", `964:${"0".repeat(10_000)}:x`]) {
      expect(() => parseSafePresets(raw)).not.toThrow();
    }
  });
});
