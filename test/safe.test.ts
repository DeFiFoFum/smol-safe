import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type Hex, getAddress, hashMessage, hashTypedData, keccak256, toHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { approvedHashSignature, buildSafeTx, buildSignatureBytes, callsOf, decodeMultiSend, safeTxHashes, safeTxTypedData } from "../src/lib/safe";
import { normalizeSignature, recoverSafeSigner } from "../src/lib/signatures";
import { parseBuilderBatch, parseProposalQuery, proposalQuery } from "../src/lib/txbuilder";

const SECURE = "0xE6219A7EbD0bF03e06991e5dc52385135A2dD14E";
const GOLDEN = "0x7cfd0840dab517160ec0912428080d774cc760ec817abcc6aacb500e48312386";
const batch = JSON.parse(readFileSync(new URL("./fixtures/golden-batch-964.json", import.meta.url), "utf8"));

// Well-known anvil test keys, never funded on a real chain.
const KEY_A = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const KEY_B = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";

describe("golden vector", () => {
  it("the 7-call batch at SECURE nonce 21 on 964 hashes to the operator's safeTxHash", () => {
    const { calls } = parseBuilderBatch(batch, 964);
    expect(calls).toHaveLength(7);
    const tx = buildSafeTx(964, calls, 21n);
    expect(tx.to).toBe("0x9641d764fc13c8B624c04430C7356C1C7C8102e2");
    expect(tx.operation).toBe(1);
    expect([tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.value]).toEqual([0n, 0n, 0n, 0n]);
    expect([tx.gasToken, tx.refundReceiver]).toEqual([zeroAddress, zeroAddress]);
    const h = safeTxHashes(964, SECURE, tx);
    expect(h.safeTxHash).toBe(GOLDEN);
    expect(keccak256(`0x1901${h.domainHash.slice(2)}${h.messageHash.slice(2)}`)).toBe(GOLDEN);
    expect(hashTypedData(safeTxTypedData(964, SECURE, tx))).toBe(GOLDEN);
  });

  it("decodeMultiSend inverts the batch encoding", () => {
    const { calls } = parseBuilderBatch(batch, 964);
    const tx = buildSafeTx(964, calls, 21n);
    expect(decodeMultiSend(tx.data)).toEqual(calls);
    expect(callsOf(tx)).toEqual(calls);
  });

  it("another nonce or chain gives another hash", () => {
    const { calls } = parseBuilderBatch(batch, 964);
    expect(safeTxHashes(964, SECURE, buildSafeTx(964, calls, 22n)).safeTxHash).not.toBe(GOLDEN);
    expect(safeTxHashes(945, SECURE, buildSafeTx(945, calls, 21n)).safeTxHash).not.toBe(GOLDEN);
  });

  it("rejects a batch for another chain", () => {
    expect(() => parseBuilderBatch(batch, 945)).toThrow(/chain 964/);
  });

  it("one call is sent as itself, operation 0", () => {
    const { calls } = parseBuilderBatch(batch, 964);
    const tx = buildSafeTx(964, [calls[0]], 5n);
    expect(tx.operation).toBe(0);
    expect(tx.to).toBe(calls[0].to);
    expect(tx.data).toBe(calls[0].data);
  });

  it("URL query format round-trips", () => {
    const { calls } = parseBuilderBatch(batch, 964);
    const q = parseProposalQuery(new URLSearchParams(proposalQuery(calls, 21n)));
    expect(q?.calls).toEqual(calls);
    expect(q?.nonce).toBe(21n);
  });
});

describe("Transaction Builder contractMethod encoding", () => {
  it("encodes from method and input values when data is null", () => {
    const { calls } = parseBuilderBatch({
      transactions: [
        {
          to: "0xBF1c1Cc2C78eB2bb02Bc4aEA62a8A6Ae3f72941c",
          value: "0",
          data: null,
          contractMethod: {
            name: "_setMarketBorrowCaps",
            inputs: [
              { name: "vTokens", type: "address[]" },
              { name: "newBorrowCaps", type: "uint256[]" },
            ],
          },
          contractInputsValues: {
            vTokens: "[0xdde3725653531b127F9897228f0f42dcD02EC0CF]",
            newBorrowCaps: "[1000000000000000000]",
          },
        },
      ],
    });
    expect(calls[0].data).toBe(batch.transactions[6].data.toLowerCase());
  });
});

describe("signatures", () => {
  const a = privateKeyToAccount(KEY_A);
  const b = privateKeyToAccount(KEY_B);
  const tx = buildSafeTx(964, parseBuilderBatch(batch, 964).calls, 21n);
  const td = safeTxTypedData(964, SECURE, tx);

  it("EIP-712 signature recovers the signer", async () => {
    const sig = normalizeSignature(await a.signTypedData(td), "eip712");
    expect(await recoverSafeSigner(GOLDEN, sig)).toBe(a.address);
  });

  it("v 0/1 from a hardware wallet path becomes 27/28", async () => {
    const sig = await a.signTypedData(td);
    const v = Number.parseInt(sig.slice(-2), 16);
    const low = (sig.slice(0, -2) + toHex(v - 27, { size: 1 }).slice(2)) as Hex;
    const n = normalizeSignature(low, "eip712");
    expect(n).toBe(sig.toLowerCase());
    expect(await recoverSafeSigner(GOLDEN, n)).toBe(a.address);
  });

  it("eth_sign (personal_sign of the raw hash) gets v + 4 and recovers with the message prefix", async () => {
    const raw = await a.signMessage({ message: { raw: GOLDEN } });
    const n = normalizeSignature(raw, "eth_sign");
    const v = Number.parseInt(n.slice(-2), 16);
    expect(v === 31 || v === 32).toBe(true);
    expect(await recoverSafeSigner(GOLDEN, n)).toBe(a.address);
    expect(hashMessage({ raw: GOLDEN })).not.toBe(GOLDEN);
  });

  it("an EIP-712 signature for another hash recovers another address", async () => {
    const other = safeTxHashes(964, SECURE, buildSafeTx(964, parseBuilderBatch(batch, 964).calls, 22n)).safeTxHash;
    const sig = normalizeSignature(await a.signTypedData(td), "eip712");
    expect(await recoverSafeSigner(other, sig)).not.toBe(a.address);
  });

  it("rejects bad lengths and v values", () => {
    expect(() => normalizeSignature("0x1234", "eip712")).toThrow(/65 bytes/);
    const bad = (`0x${"11".repeat(64)}05`) as Hex;
    expect(() => normalizeSignature(bad, "eip712")).toThrow(/unsupported/);
    const v31 = (`0x${"11".repeat(64)}1f`) as Hex;
    expect(() => normalizeSignature(v31, "eip712")).toThrow(/unsupported/);
  });

  it("orders entries by owner address ascending and rejects duplicates", async () => {
    const sa = normalizeSignature(await a.signTypedData(td), "eip712");
    const sb = normalizeSignature(await b.signTypedData(td), "eip712");
    const owner = getAddress("0x0000000000000000000000000000000000000abc");
    const pre = approvedHashSignature(owner);
    const bytes = buildSignatureBytes([
      { signer: b.address, data: sb },
      { signer: owner, data: pre },
      { signer: a.address, data: sa },
    ]);
    const order = [owner, a.address, b.address].sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1));
    const parts = [0, 1, 2].map((i) => `0x${bytes.slice(2 + i * 130, 2 + (i + 1) * 130)}`);
    const bySigner: Record<string, string> = { [owner]: pre, [a.address]: sa, [b.address]: sb };
    expect(parts).toEqual(order.map((o) => bySigner[o]));
    expect(pre.slice(-2)).toBe("01");
    expect(pre.slice(2, 66)).toBe(`000000000000000000000000${owner.slice(2).toLowerCase()}`);
    expect(() => buildSignatureBytes([{ signer: a.address, data: sa }, { signer: a.address, data: sa }])).toThrow(/duplicate/);
  });
});

describe("decoding", async () => {
  const { decodeKnown } = await import("../src/lib/decode");
  it("decodes every call of the golden batch with the built-in list", () => {
    const { calls } = parseBuilderBatch(batch, 964);
    const sigs = calls.map((c) => decodeKnown(c.data)?.signature);
    expect(sigs).toEqual([
      "setFlashLoanEnabled(bool)",
      "setFlashLoanFeeMantissa(uint256,uint256)",
      "_setReserveFactor(uint256)",
      "setWhiteListFlashLoanAccount(address,bool)",
      "setCollateralFactor(address,uint256,uint256)",
      "_setMarketSupplyCaps(address[],uint256[])",
      "_setMarketBorrowCaps(address[],uint256[])",
    ]);
  });
});
