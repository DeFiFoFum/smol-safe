/**
 * Differential fuzz of the security core against the real Safe v1.4.1 contracts on an Anvil fork
 * of 964. FORK ONLY: it deploys Safes, sets code and balances. It does not start the app.
 *
 *   FORK_RPC=http://127.0.0.1:8556 FUZZ_SEED=<n> FUZZ_RUNS=1000 pnpm fuzz:fork
 *
 * Each property prints its seed. Rerun with the same FUZZ_SEED to replay a failure.
 */
import { mkdirSync, writeFileSync } from "node:fs";

import fc from "fast-check";
import {
  type AbiFunction,
  type Address,
  type Hex,
  bytesToHex,
  concatHex,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  pad,
  parseAbi,
  parseAbiItem,
  toFunctionSelector,
  toHex,
  zeroAddress,
} from "viem";
import { type HDAccount, mnemonicToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bittensor } from "../src/lib/chains";
import { decode4byte, decodeKnown } from "../src/lib/decode";
import {
  type Call,
  type SafeTx,
  approvedHashSignature,
  buildSafeTx,
  callsOf,
  decodeMultiSend,
  encodeMultiSend,
  safeTxArgs,
  safeTxHashes,
  safeTxTypedData,
} from "../src/lib/safe";
import { SAFE_ABI } from "../src/lib/safeAbi";
import { normalizeSignature } from "../src/lib/signatures";
import { type StoredSignature, verifyProposal } from "../src/lib/verify";

const FORK = process.env.FORK_RPC ?? "http://127.0.0.1:8556";
const RUNS = Number(process.env.FUZZ_RUNS ?? 1000);
const BASE_SEED = Number(process.env.FUZZ_SEED ?? Date.now() % 2 ** 31);
const seedFor = (n: number) => (BASE_SEED + n * 7919) % 2 ** 31;

const SINGLETON_L2: Address = "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762";
const FACTORY: Address = "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67";
const FALLBACK: Address = "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99";
const MNEMONIC = "test test test test test test test test test test test junk";
const ACCOUNTS: HDAccount[] = Array.from({ length: 12 }, (_, i) => mnemonicToAccount(MNEMONIC, { addressIndex: i }));

/**
 * Recorder runtime: emits LOG1(topic = caller, data = callvalue || calldata) and stops.
 * CALLVALUE 0 MSTORE; CALLDATACOPY(32, 0, CALLDATASIZE); LOG1(0, 32 + CALLDATASIZE, CALLER); STOP
 */
const RECORDER_CODE: Hex = "0x34600052366000602037336020360160 00a100".replace(/\s/g, "") as Hex;
const RECORDERS: Address[] = [
  "0x000000000000000000000000000000000000Ec01",
  "0x000000000000000000000000000000000000ec02",
  "0x000000000000000000000000000000000000Ec03",
].map((a) => getAddress(a.toLowerCase()));

const FUZZ_ABI = parseAbi([
  "function setup(address[] _owners, uint256 _threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)",
  "function createProxyWithNonce(address _singleton, bytes initializer, uint256 saltNonce) returns (address proxy)",
  "function checkNSignatures(bytes32 dataHash, bytes data, bytes signatures, uint256 requiredSignatures) view",
  "function encodeTransactionData(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 _nonce) view returns (bytes)",
]);

const pc = createPublicClient({ chain: bittensor, transport: http(FORK, { timeout: 60_000 }) });
const rpc = (method: string, params: unknown[] = []) => pc.request({ method: method as never, params: params as never });
const wallet = (a: HDAccount) => createWalletClient({ account: a, chain: bittensor, transport: http(FORK) });

interface TestSafe {
  address: Address;
  owners: HDAccount[];
  nonOwners: HDAccount[];
  threshold: number;
  nonce: bigint;
}

let salt = BigInt(Date.now());

async function deploySafe(owners: HDAccount[], threshold: number): Promise<Address> {
  const initializer = encodeFunctionData({
    abi: FUZZ_ABI,
    functionName: "setup",
    args: [owners.map((o) => o.address), BigInt(threshold), zeroAddress, "0x", FALLBACK, zeroAddress, 0n, zeroAddress],
  });
  salt += 1n;
  const { request, result } = await pc.simulateContract({
    account: ACCOUNTS[0],
    address: FACTORY,
    abi: FUZZ_ABI,
    functionName: "createProxyWithNonce",
    args: [SINGLETON_L2, initializer, salt],
  });
  const h = await wallet(ACCOUNTS[0]).writeContract(request);
  expect((await pc.waitForTransactionReceipt({ hash: h })).status).toBe("success");
  return getAddress(result);
}

/** Deterministic pick, so the Safe pool follows the seed too. */
function prng(seed: number) {
  let x = seed || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 2 ** 32;
  };
}

const safes: TestSafe[] = [];
let execSafe: TestSafe;
const log: string[] = [];

beforeAll(async () => {
  expect(await pc.getChainId()).toBe(964);
  for (const a of ACCOUNTS) await rpc("anvil_setBalance", [a.address, "0xD3C21BCECCEDA1000000"]);
  for (const r of RECORDERS) await rpc("anvil_setCode", [r, RECORDER_CODE]);
  const rand = prng(seedFor(99));
  // A pool of Safes with random owner sets (1 to 6 of the 12 accounts) and thresholds.
  for (let i = 0; i < 10; i++) {
    const shuffled = [...ACCOUNTS].sort(() => rand() - 0.5);
    const n = 1 + Math.floor(rand() * 6);
    const owners = shuffled.slice(0, n);
    const threshold = 1 + Math.floor(rand() * n);
    const address = await deploySafe(owners, threshold);
    safes.push({ address, owners, nonOwners: ACCOUNTS.filter((a) => !owners.includes(a)), threshold, nonce: 0n });
  }
  const execAddress = await deploySafe([ACCOUNTS[0]], 1);
  await rpc("anvil_setBalance", [execAddress, "0xD3C21BCECCEDA1000000"]);
  execSafe = { address: execAddress, owners: [ACCOUNTS[0]], nonOwners: [], threshold: 1, nonce: 0n };
  log.push(`base seed ${BASE_SEED}, runs ${RUNS}`);
  log.push(`safe pool: ${safes.map((s) => `${s.owners.length}/${s.threshold}`).join(" ")}`);
}, 600_000);

afterAll(() => {
  mkdirSync("e2e-out", { recursive: true });
  writeFileSync("e2e-out/fuzz-results.txt", `${log.join("\n")}\n`);
});

// ---------- arbitraries ----------
const MAX = 2n ** 256n - 1n;
const arbAddress = fc.uint8Array({ minLength: 20, maxLength: 20 }).map((b) => getAddress(bytesToHex(b)));
const arbUint = fc.oneof(fc.constant(0n), fc.bigInt(0n, 2n ** 64n), fc.bigInt(0n, MAX), fc.constant(MAX));
const arbData = (max: number) => fc.uint8Array({ minLength: 0, maxLength: max }).map((b) => (b.length ? bytesToHex(b) : "0x") as Hex);
const arbCall = (maxData: number, values = arbUint) => fc.record({ to: arbAddress, value: values, data: arbData(maxData) });

const arbSafeTx: fc.Arbitrary<SafeTx> = fc.record({
  to: arbAddress,
  value: arbUint,
  data: arbData(700),
  operation: fc.constantFrom(0 as const, 1 as const),
  safeTxGas: arbUint,
  baseGas: arbUint,
  gasPrice: arbUint,
  gasToken: fc.oneof(fc.constant(zeroAddress as Address), arbAddress),
  refundReceiver: fc.oneof(fc.constant(zeroAddress as Address), arbAddress),
  nonce: arbUint,
});

async function check<T>(name: string, n: number, arb: fc.Arbitrary<T>, pred: (v: T) => Promise<void>) {
  const seed = seedFor(n);
  await fc.assert(fc.asyncProperty(arb, pred), { seed, numRuns: RUNS, endOnFailure: true });
  log.push(`${name}: ${RUNS} cases, seed ${seed}`);
  console.log(log[log.length - 1]);
}

describe("1. hash: app vs Safe.getTransactionHash, domainSeparator, encodeTransactionData", () => {
  it("random SafeTx fields", async () => {
    await check("hash", 1, fc.tuple(fc.nat(9), arbSafeTx), async ([i, tx]) => {
      const safe = safes[i].address;
      const h = safeTxHashes(964, safe, tx);
      const [onHash, onDomain, onEnc] = await Promise.all([
        pc.readContract({ address: safe, abi: SAFE_ABI, functionName: "getTransactionHash", args: [...safeTxArgs(tx), tx.nonce] }),
        pc.readContract({ address: safe, abi: SAFE_ABI, functionName: "domainSeparator" }),
        pc.readContract({ address: safe, abi: FUZZ_ABI, functionName: "encodeTransactionData", args: [...safeTxArgs(tx), tx.nonce] }),
      ]);
      expect(onHash).toBe(h.safeTxHash);
      expect(onDomain).toBe(h.domainHash);
      expect(onEnc).toBe(concatHex(["0x1901", h.domainHash, h.messageHash]));
    });
  }, 1_800_000);
});

describe("2. MultiSend encoding and on-chain execution", () => {
  it("encode then decode gives the same calls (1 to 20 calls)", async () => {
    await check("multisend roundtrip", 2, fc.array(arbCall(600), { minLength: 1, maxLength: 20 }), async (calls) => {
      expect(decodeMultiSend(encodeMultiSend(calls))).toEqual(calls.map((c) => ({ ...c, data: c.data.toLowerCase() })));
      const tx = buildSafeTx(964, calls, 0n);
      expect(callsOf(tx)).toEqual(calls.map((c) => ({ ...c, data: c.data.toLowerCase() })));
    });
  }, 600_000);

  it("a random batch executes exactly those calls, in order", async () => {
    const arbBatch = fc.array(
      fc.record({ to: fc.constantFrom(...RECORDERS), value: fc.bigInt(0n, 10n ** 15n), data: arbData(120) }),
      { minLength: 1, maxLength: 5 },
    );
    await check("multisend execution", 3, arbBatch, async (calls: Call[]) => {
      const tx = buildSafeTx(964, calls, execSafe.nonce);
      const owner = ACCOUNTS[0];
      const { request } = await pc.simulateContract({
        account: owner,
        address: execSafe.address,
        abi: SAFE_ABI,
        functionName: "execTransaction",
        args: [...safeTxArgs(tx), approvedHashSignature(owner.address)],
      });
      const h = await wallet(owner).writeContract(request);
      const r = await pc.waitForTransactionReceipt({ hash: h });
      expect(r.status).toBe("success");
      execSafe.nonce += 1n;
      const recs = r.logs.filter((l) => RECORDERS.includes(getAddress(l.address)));
      expect(recs).toHaveLength(calls.length);
      recs.forEach((l, i) => {
        expect(getAddress(l.address)).toBe(calls[i].to);
        expect(l.topics[0]).toBe(pad(execSafe.address.toLowerCase() as Hex, { size: 32 }));
        expect(l.data.toLowerCase()).toBe(concatHex([pad(toHex(calls[i].value), { size: 32 }), calls[i].data]).toLowerCase());
      });
    });
  }, 1_800_000);
});

type Kind = "eip712" | "eth_sign" | "nonOwner" | "wrongHash" | "wrongV" | "ethSignNoPlus4" | "duplicate";

describe("3. signatures: app decision vs checkNSignatures", () => {
  it("random owner sets, thresholds and signature mixes", async () => {
    const arbCase = fc.record({
      safe: fc.nat(9),
      calls: fc.array(fc.record({ to: fc.constantFrom(...RECORDERS), value: fc.bigInt(0n, 10n ** 15n), data: arbData(64) }), {
        minLength: 1,
        maxLength: 3,
      }),
      entries: fc.array(
        fc.record({
          kind: fc.constantFrom<Kind>("eip712", "eth_sign", "nonOwner", "wrongHash", "wrongV", "ethSignNoPlus4", "duplicate"),
          who: fc.nat(20),
          v: fc.constantFrom(0, 26, 29, 30, 33, 34),
        }),
        { maxLength: 8 },
      ),
      approvals: fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
      executor: fc.constantFrom("none", "owner", "nonOwner"),
      executorWho: fc.nat(20),
    });
    let positives = 0;
    let negatives = 0;
    let entryChecks = 0;
    await check("signatures", 4, arbCase, async (c) => {
      const s = safes[c.safe];
      const tx = buildSafeTx(964, c.calls, s.nonce);
      const h = safeTxHashes(964, s.address, tx);
      const enc = concatHex(["0x1901", h.domainHash, h.messageHash]);
      const td = safeTxTypedData(964, s.address, tx);
      const otherTd = safeTxTypedData(964, s.address, buildSafeTx(964, c.calls, s.nonce + 1n));
      const truth = new Set<Address>();
      const validSigners = new Set<Address>();
      const stored: StoredSignature[] = [];
      for (const e of c.entries) {
        const owner = s.owners[e.who % s.owners.length];
        const non = s.nonOwners[e.who % s.nonOwners.length];
        if (e.kind === "eip712") {
          stored.push({ signer: owner.address, signature: normalizeSignature(await owner.signTypedData(td), "eip712") });
          truth.add(owner.address);
          validSigners.add(owner.address);
        } else if (e.kind === "eth_sign") {
          stored.push({ signer: owner.address, signature: normalizeSignature(await owner.signMessage({ message: { raw: h.safeTxHash } }), "eth_sign") });
          truth.add(owner.address);
          validSigners.add(owner.address);
        } else if (e.kind === "nonOwner" && non) {
          stored.push({ signer: non.address, signature: normalizeSignature(await non.signTypedData(td), "eip712") });
        } else if (e.kind === "wrongHash") {
          stored.push({ signer: owner.address, signature: normalizeSignature(await owner.signTypedData(otherTd), "eip712") });
        } else if (e.kind === "wrongV") {
          const sig = await owner.signTypedData(td);
          stored.push({ signer: owner.address, signature: concatHex([sig.slice(0, 130) as Hex, toHex(e.v, { size: 1 })]) });
        } else if (e.kind === "ethSignNoPlus4") {
          // personal_sign output stored without the +4: the Safe reads it as an EIP-712 signature
          stored.push({ signer: owner.address, signature: await owner.signMessage({ message: { raw: h.safeTxHash } }) });
        } else if (e.kind === "duplicate" && stored.length > 0) {
          stored.push({ ...stored[e.who % stored.length] });
        }
      }
      const approvers = s.owners.filter((_, i) => c.approvals[i]);
      for (const o of approvers) {
        const ah = await wallet(o).writeContract({ address: s.address, abi: SAFE_ABI, functionName: "approveHash", args: [h.safeTxHash] });
        await pc.waitForTransactionReceipt({ hash: ah });
        truth.add(o.address);
      }
      let executor: Address | undefined;
      if (c.executor === "owner") executor = s.owners[c.executorWho % s.owners.length].address;
      if (c.executor === "nonOwner" && s.nonOwners.length) executor = s.nonOwners[c.executorWho % s.nonOwners.length].address;
      // The sender never counts by itself. Its own approveHash does not count either when it sends:
      // the Safe accepts that v = 1 entry for msg.sender with any hash.
      const usable = new Set(truth);
      if (executor && approvers.some((o) => o.address === executor) && !validSigners.has(executor)) usable.delete(executor);

      const outsider = ACCOUNTS.find((a) => !s.owners.includes(a))?.address ?? "0x000000000000000000000000000000000000dEaD";
      const from = executor ?? outsider;

      const v = await verifyProposal({ client: pc, chainId: 964, safe: s.address, tx, storedSafeTxHash: h.safeTxHash, signatures: stored, executor });
      expect(v.hashOk).toBe(true);
      expect(new Set(v.confirmations.map((x) => x.signer))).toEqual(truth);
      const expectExec = usable.size >= s.threshold;
      expect(v.canExecute).toBe(expectExec);

      const call = (sigs: Hex, req: number, account: Address) =>
        pc
          .readContract({ address: s.address, abi: FUZZ_ABI, functionName: "checkNSignatures", args: [h.safeTxHash, enc, sigs, BigInt(req)], account })
          .then(() => true)
          .catch(() => false);

      if (v.canExecute) {
        positives++;
        expect(await call(v.signatureBytes!, s.threshold, from)).toBe(true);
        // No entry in the bytes may be a v = 1 entry for the sender.
        for (let k = 0; k < s.threshold; k++) {
          const chunk = v.signatureBytes!.slice(2 + k * 130, 2 + (k + 1) * 130);
          if (chunk.endsWith("01") && executor) expect(chunk.slice(24, 64)).not.toBe(executor.slice(2).toLowerCase());
        }
      } else {
        negatives++;
        // Every valid confirmation the app found, sorted, is still not enough for the contract.
        const sorted = [...v.confirmations].filter((x) => usable.has(x.signer)).sort((a, b) => (BigInt(a.signer) < BigInt(b.signer) ? -1 : 1));
        expect(await call(sorted.length ? concatHex(sorted.map((x) => x.data)) : "0x", s.threshold, from)).toBe(false);
      }
      // Each stored signature on its own: the app and the contract must agree on validity.
      for (let i = 0; i < stored.length; i++) {
        const r = v.signatures[i];
        if (r.reason === "duplicate") continue;
        entryChecks++;
        expect(await call(stored[i].signature, 1, outsider)).toBe(r.ok);
      }
    });
    log.push(`signatures: ${positives} executable, ${negatives} not executable, ${entryChecks} single-signature checks`);
    console.log(log[log.length - 1]);
  }, 3_600_000);
});

const KNOWN_SIGS = [
  "addOwnerWithThreshold(address,uint256)",
  "removeOwner(address,address,uint256)",
  "swapOwner(address,address,address)",
  "changeThreshold(uint256)",
  "transfer(address,uint256)",
  "approve(address,uint256)",
  "setCollateralFactor(address,uint256,uint256)",
  "_setMarketSupplyCaps(address[],uint256[])",
  "_setMarketBorrowCaps(address[],uint256[])",
  "_setActionsPaused(address[],uint8[],bool)",
  "setFlashLoanEnabled(bool)",
  "grantRole(bytes32,address)",
  "upgradeToAndCall(address,bytes)",
];

function argArb(type: string): fc.Arbitrary<unknown> {
  if (type.endsWith("[]")) return fc.array(argArb(type.slice(0, -2)), { maxLength: 4 });
  if (type === "address") return arbAddress;
  if (type === "uint256") return arbUint;
  if (type === "uint8") return fc.integer({ min: 0, max: 255 });
  if (type === "bool") return fc.boolean();
  if (type === "bytes32") return fc.uint8Array({ minLength: 32, maxLength: 32 }).map((b) => bytesToHex(b));
  if (type === "bytes") return arbData(80);
  throw new Error(type);
}

const arbEncodedKnown = fc.constantFrom(...KNOWN_SIGS).chain((sig) => {
  const item = parseAbiItem(`function ${sig}`) as AbiFunction;
  return fc
    .tuple(...item.inputs.map((i) => argArb(i.type)))
    .map((args) => encodeFunctionData({ abi: [item], functionName: item.name, args }) as Hex);
});

describe("4. decoded view vs raw data", () => {
  it("never claims another selector or other bytes than the raw data", async () => {
    const counts = { encodedKnown: 0, encodedKnownDecoded: 0, random: 0, randomDecoded: 0, knownSelectorJunk: 0, knownSelectorJunkDecoded: 0 };
    const knownSelectors = KNOWN_SIGS.map((s) => toFunctionSelector(`function ${s}`));
    const arbInput = fc.oneof(
      arbEncodedKnown.map((d) => ({ cat: "encodedKnown" as const, d })),
      arbData(200).map((d) => ({ cat: "random" as const, d })),
      fc.tuple(fc.constantFrom(...knownSelectors), arbData(150)).map(([s, rest]) => ({ cat: "knownSelectorJunk" as const, d: concatHex([s, rest]) })),
    );
    // A hostile 4byte answer: right and wrong signatures for the selector.
    const arbCandidates = fc.array(fc.constantFrom(...KNOWN_SIGS, "foo(uint256)", "transfer(address,uint256,bytes)", "bar(bytes)"), { maxLength: 6 });
    const realFetch = globalThis.fetch;
    try {
      await check("decode", 5, fc.tuple(arbInput, arbCandidates), async ([{ cat, d }, cands]) => {
        counts[cat]++;
        const k = decodeKnown(d);
        if (k) {
          counts[`${cat}Decoded` as keyof typeof counts]++;
          expect(toFunctionSelector(`function ${k.signature}`)).toBe(d.slice(0, 10).toLowerCase());
          const item = parseAbiItem(`function ${k.signature}`) as AbiFunction;
          expect(encodeFunctionData({ abi: [item], functionName: item.name, args: k.args as unknown[] }).toLowerCase()).toBe(d.toLowerCase());
        }
        if (cat === "encodedKnown") expect(k).not.toBeNull();
        globalThis.fetch = (async () =>
          new Response(JSON.stringify({ results: cands.map((t) => ({ text_signature: t })) }), { status: 200 })) as typeof fetch;
        for (const g of await decode4byte(d)) {
          expect(toFunctionSelector(`function ${g.signature}`)).toBe(d.slice(0, 10).toLowerCase());
          const item = parseAbiItem(`function ${g.signature}`) as AbiFunction;
          expect(encodeFunctionData({ abi: [item], functionName: item.name, args: g.args as unknown[] }).toLowerCase()).toBe(d.toLowerCase());
        }
      });
    } finally {
      globalThis.fetch = realFetch;
    }
    log.push(`decode counts: ${JSON.stringify(counts)}`);
    console.log(log[log.length - 1]);
    console.log(log.join("\n"));
  }, 600_000);
});
