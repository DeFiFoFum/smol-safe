import { describe, expect, it } from "vitest";

import { bittensor } from "../src/lib/chains";
import { classifySwitchError, switchOrAddChain } from "../src/lib/walletChain";

describe("classifySwitchError", () => {
  it.each([
    ["code 4902", { code: 4902, message: "Unrecognized chain" }],
    ["nested data.originalError 4902", { code: -32603, message: "Internal error", data: { originalError: { code: 4902 } } }],
    ["nested cause 4902", { code: -32603, message: "x", cause: { cause: { code: 4902 } } }],
    ["message only, unrecognized chain id", new Error("Unrecognized chain ID 0x3c4. Try adding the chain using wallet_addEthereumChain first")],
    ["message only, add hint", { message: "Please call wallet_addEthereumChain" }],
    ["message in originalError", { code: -32603, data: { originalError: { message: "unrecognized chain id \"0x3c4\"" } } }],
  ])("%s: add the chain", (_name, e) => {
    expect(classifySwitchError(e)).toBe("add");
  });

  it.each([
    ["code 4001", { code: 4001, message: "User rejected the request." }],
    ["nested 4001", { code: -32603, data: { originalError: { code: 4001 } } }],
    ["4001 wins over an add hint", { code: 4001, message: "Unrecognized chain ID 0x3c4" }],
    ["nested 4001 wins over a top-level 4902", { code: 4902, data: { originalError: { code: 4001 } } }],
  ])("%s: cancel", (_name, e) => {
    expect(classifySwitchError(e)).toBe("cancel");
  });

  it.each([
    ["unrelated error", { code: -32002, message: "Request already pending" }],
    ["plain string", "boom"],
    ["null", null],
    ["undefined", undefined],
  ])("%s: other", (_name, e) => {
    expect(classifySwitchError(e)).toBe("other");
  });

  it("does not loop on a cyclic cause", () => {
    const e: { message: string; cause?: unknown } = { message: "x" };
    e.cause = e;
    expect(classifySwitchError(e)).toBe("other");
  });
});

/** An EIP-1193 provider mock that records calls. `onSwitch` decides each switch attempt. */
function mockProvider(opts: { onSwitch: (attempt: number, known: boolean) => unknown; addSwitches?: boolean; onAdd?: () => unknown }) {
  let chainId = "0x1";
  let known = false;
  let switches = 0;
  const calls: string[] = [];
  const request = async ({ method, params }: { method: string; params?: unknown }) => {
    calls.push(method);
    const target = (params as [{ chainId: string }] | undefined)?.[0]?.chainId;
    if (method === "wallet_switchEthereumChain") {
      const err = opts.onSwitch(++switches, known);
      if (err) throw err;
      chainId = target!;
      return null;
    }
    if (method === "wallet_addEthereumChain") {
      const err = opts.onAdd?.();
      if (err) throw err;
      known = true;
      if (opts.addSwitches) chainId = target!;
      return null;
    }
    if (method === "eth_chainId") return chainId;
    throw new Error(`unexpected ${method}`);
  };
  return { request, calls, chainId: () => chainId };
}

const UNRECOGNIZED = () => new Error("Unrecognized chain ID 0x3c4. Try adding the chain using wallet_addEthereumChain first");

describe("switchOrAddChain with a mocked EIP-1193 provider", () => {
  it("message-only error: adds the chain, switches again, ends on 0x3c4", async () => {
    const p = mockProvider({ onSwitch: (_n, known) => (known ? null : UNRECOGNIZED()) });
    expect(await switchOrAddChain(p.request, bittensor)).toBe("switched");
    expect(p.calls).toEqual(["wallet_switchEthereumChain", "wallet_addEthereumChain", "wallet_switchEthereumChain"]);
    expect(await p.request({ method: "eth_chainId" })).toBe("0x3c4");
  });

  it("sends the chain params to wallet_addEthereumChain", async () => {
    let added: unknown;
    const p = mockProvider({ onSwitch: (_n, known) => (known ? null : { code: 4902 }) });
    const spy = async (a: { method: string; params?: unknown }) => {
      if (a.method === "wallet_addEthereumChain") added = a.params;
      return p.request(a);
    };
    await switchOrAddChain(spy, bittensor);
    expect(added).toEqual([{ chainId: "0x3c4", chainName: bittensor.name, nativeCurrency: bittensor.nativeCurrency, rpcUrls: [...bittensor.rpcUrls.default.http] }]);
  });

  it("a wallet that switches on add still gets the second switch, which succeeds", async () => {
    const p = mockProvider({ onSwitch: (_n, known) => (known ? null : { code: 4902 }), addSwitches: true });
    expect(await switchOrAddChain(p.request, bittensor)).toBe("switched");
    expect(p.chainId()).toBe("0x3c4");
  });

  it("a known chain switches with one call", async () => {
    const p = mockProvider({ onSwitch: () => null });
    expect(await switchOrAddChain(p.request, bittensor)).toBe("switched");
    expect(p.calls).toEqual(["wallet_switchEthereumChain"]);
  });

  it("4001 on switch is a clean cancel: no add, no retry", async () => {
    const p = mockProvider({ onSwitch: () => ({ code: 4001, message: "User rejected the request." }) });
    expect(await switchOrAddChain(p.request, bittensor)).toBe("cancelled");
    expect(p.calls).toEqual(["wallet_switchEthereumChain"]);
  });

  it("4001 on add is a clean cancel: no second switch", async () => {
    const p = mockProvider({ onSwitch: () => UNRECOGNIZED(), onAdd: () => ({ code: 4001 }) });
    expect(await switchOrAddChain(p.request, bittensor)).toBe("cancelled");
    expect(p.calls).toEqual(["wallet_switchEthereumChain", "wallet_addEthereumChain"]);
  });

  it("4001 on the second switch after add is a clean cancel", async () => {
    const p = mockProvider({ onSwitch: (n) => (n === 1 ? UNRECOGNIZED() : { code: 4001 }) });
    expect(await switchOrAddChain(p.request, bittensor)).toBe("cancelled");
    expect(p.calls).toEqual(["wallet_switchEthereumChain", "wallet_addEthereumChain", "wallet_switchEthereumChain"]);
  });

  it("a closed guard blocks before any request", async () => {
    const p = mockProvider({ onSwitch: () => null });
    expect(await switchOrAddChain(p.request, bittensor, () => false)).toBe("blocked");
    expect(p.calls).toEqual([]);
  });

  it("a guard that closes after the failed switch blocks the add and the second switch", async () => {
    let open = true;
    const p = mockProvider({
      onSwitch: () => {
        open = false; // a signature request opened while the wallet answered
        return UNRECOGNIZED();
      },
    });
    expect(await switchOrAddChain(p.request, bittensor, () => open)).toBe("blocked");
    expect(p.calls).toEqual(["wallet_switchEthereumChain"]);
  });

  it("switches again only once: a second unrecognized error is thrown, not looped", async () => {
    const p = mockProvider({ onSwitch: () => UNRECOGNIZED() });
    await expect(switchOrAddChain(p.request, bittensor)).rejects.toThrow(/Unrecognized chain ID/);
    expect(p.calls).toEqual(["wallet_switchEthereumChain", "wallet_addEthereumChain", "wallet_switchEthereumChain"]);
  });

  it("an unrelated switch error is thrown without an add", async () => {
    const err = { code: -32002, message: "Request already pending" };
    const p = mockProvider({ onSwitch: () => err });
    await expect(switchOrAddChain(p.request, bittensor)).rejects.toBe(err);
    expect(p.calls).toEqual(["wallet_switchEthereumChain"]);
  });
});
