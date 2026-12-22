/**
 * End-to-end test on an Anvil fork of Bittensor EVM (964). FORK ONLY: it impersonates the Safe
 * to change its owners. It starts the built app (`pnpm build` first) against the fork and drives
 * it through the HTTP API with anvil test keys, the way the browser does.
 *
 *   FORK_RPC=http://127.0.0.1:8556 pnpm e2e:fork
 *
 * The fork must have the Bittensor precompiles etched (the batch sets a collateral factor, which
 * reads the oracle).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  type Address,
  type Hex,
  type PublicClient,
  concatHex,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  parseAbi,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bittensor } from "../src/lib/chains";
import { approvedHashSignature, buildSafeTx, safeTxArgs, safeTxHashes, safeTxTypedData } from "../src/lib/safe";
import { SAFE_ABI, SENTINEL_OWNERS } from "../src/lib/safeAbi";
import { callToJson, txFromJson } from "../src/lib/serialize";
import { normalizeSignature } from "../src/lib/signatures";
import { parseBuilderBatch } from "../src/lib/txbuilder";
import { verifyProposal } from "../src/lib/verify";

const FORK = process.env.FORK_RPC ?? "http://127.0.0.1:8556";
const PORT = Number(process.env.E2E_PORT ?? 3999);
const APP = `http://127.0.0.1:${PORT}`;

const SAFE: Address = "0xE6219A7EbD0bF03e06991e5dc52385135A2dD14E";
const NONCE = 21n;
const GOLDEN = "0x7cfd0840dab517160ec0912428080d774cc760ec817abcc6aacb500e48312386";
const COMPTROLLER: Address = "0xBF1c1Cc2C78eB2bb02Bc4aEA62a8A6Ae3f72941c";
const VWSTTAO: Address = "0xdde3725653531b127F9897228f0f42dcD02EC0CF";
const VSN4: Address = "0x44A82d9dCaDeE02F5E8d85307095C1B10eA87252";

// Anvil default test keys (public, never funded on a real chain).
const KEYS = [
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
  "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba",
] as const;
const [K1, K2, K3, KA, KC] = KEYS.map((k) => privateKeyToAccount(k));

const COMPTROLLER_ABI = parseAbi([
  "function borrowCaps(address) view returns (uint256)",
  "function markets(address) view returns (bool, uint256)",
]);

const batch = JSON.parse(readFileSync(new URL("../test/fixtures/golden-batch-964.json", import.meta.url), "utf8"));
const { calls } = parseBuilderBatch(batch, 964);

const pc = createPublicClient({ chain: bittensor, transport: http(FORK) }) as PublicClient;
const rpc = (method: string, params: unknown[] = []) => pc.request({ method: method as never, params: params as never });
const wallet = (acc: (typeof K1)) => createWalletClient({ account: acc, chain: bittensor, transport: http(FORK) });

/** Sends a Safe self-call as the impersonated Safe (fork only). */
async function asSafe(data: Hex) {
  await rpc("anvil_impersonateAccount", [SAFE]);
  await rpc("anvil_setBalance", [SAFE, "0x56BC75E2D63100000"]);
  const h = (await rpc("eth_sendTransaction", [{ from: SAFE, to: SAFE, data }])) as Hex;
  const r = await pc.waitForTransactionReceipt({ hash: h });
  expect(r.status).toBe("success");
  await rpc("anvil_stopImpersonatingAccount", [SAFE]);
}

async function owners(): Promise<Address[]> {
  return (await pc.readContract({ address: SAFE, abi: SAFE_ABI, functionName: "getOwners" })).map((o) => getAddress(o));
}

async function prevOf(o: Address): Promise<Address> {
  const list = await owners();
  const i = list.indexOf(o);
  return i <= 0 ? SENTINEL_OWNERS : list[i - 1];
}

// ---- app server ----
let server: ChildProcess | null = null;
let cookie = "";
let dbPath = "";
const password = `pw-${Math.random().toString(36).slice(2)}-${Date.now()}`;

async function startApp() {
  const dir = mkdtempSync(join(tmpdir(), "smol-safe-e2e-"));
  dbPath = join(dir, "db.sqlite");
  server = spawn("node_modules/.bin/next", ["start", "-p", String(PORT), "-H", "127.0.0.1"], {
    env: {
      ...process.env,
      RPC_URL_964: FORK,
      DB_PATH: dbPath,
      APP_PASSWORD: password,
      SESSION_SECRET: `${Math.random().toString(36)}${Math.random().toString(36)}${Date.now()}`,
      COOKIE_SECURE: "false",
    },
    stdio: "ignore",
  });
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${APP}/login`);
      if (r.ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}

async function stopApp() {
  server?.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 500));
  server = null;
  if (dbPath) rmSync(join(dbPath, ".."), { recursive: true, force: true });
}

async function call(method: string, path: string, body?: unknown) {
  const r = await fetch(`${APP}${path}`, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, unknown> };
}

async function login() {
  const bad = await fetch(`${APP}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "wrong" }) });
  expect(bad.status).toBe(401);
  const r = await fetch(`${APP}/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
  expect(r.status).toBe(200);
  cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  expect(cookie).toMatch(/^smol_session=/);
}

/** The browser path: load the proposal from the API and verify it against the chain. */
async function clientVerify(executor?: Address) {
  const { json } = await call("GET", `/api/proposals/${GOLDEN}`);
  const p = json.proposal as { tx: Parameters<typeof txFromJson>[0] };
  const tx = txFromJson(p.tx);
  const v = await verifyProposal({
    client: pc,
    chainId: 964,
    safe: SAFE,
    tx,
    storedSafeTxHash: GOLDEN,
    signatures: json.signatures as { signer: string; signature: Hex }[],
    executor,
  });
  return { v, tx, json };
}

async function sign712(acc: typeof K1, nonce = NONCE): Promise<Hex> {
  const tx = buildSafeTx(964, calls, nonce);
  return normalizeSignature(await acc.signTypedData(safeTxTypedData(964, SAFE, tx)), "eip712");
}

async function execAs(acc: typeof K1, signatures: Hex) {
  const tx = buildSafeTx(964, calls, NONCE);
  const w = wallet(acc);
  const { request } = await pc.simulateContract({ account: acc, address: SAFE, abi: SAFE_ABI, functionName: "execTransaction", args: [...safeTxArgs(tx), signatures] });
  const h = await w.writeContract(request);
  return { hash: h, receipt: await pc.waitForTransactionReceipt({ hash: h }) };
}

async function checkStateAfter() {
  expect(await pc.readContract({ address: SAFE, abi: SAFE_ABI, functionName: "nonce" })).toBe(NONCE + 1n);
  expect(await pc.readContract({ address: COMPTROLLER, abi: COMPTROLLER_ABI, functionName: "borrowCaps", args: [VWSTTAO] })).toBe(10n ** 18n);
  const [listed, cf] = await pc.readContract({ address: COMPTROLLER, abi: COMPTROLLER_ABI, functionName: "markets", args: [VSN4] });
  expect(listed).toBe(true);
  expect(cf).toBe(25n * 10n ** 16n);
}

let snapshot: Hex;

beforeAll(async () => {
  expect(await pc.getChainId()).toBe(964);
  expect(await pc.readContract({ address: SAFE, abi: SAFE_ABI, functionName: "nonce" })).toBe(NONCE);
  expect(safeTxHashes(964, SAFE, buildSafeTx(964, calls, NONCE)).safeTxHash).toBe(GOLDEN);
  snapshot = (await rpc("evm_snapshot")) as Hex;
}, 60_000);

afterAll(async () => {
  await stopApp();
  await rpc("evm_revert", [snapshot]);
});

describe("auth", () => {
  it("every route needs a session", async () => {
    await startApp();
    const api = await fetch(`${APP}/api/proposals?chainId=964&safe=${SAFE}`);
    expect(api.status).toBe(401);
    const page = await fetch(`${APP}/safe/964/${SAFE}`, { redirect: "manual" });
    expect([307, 308]).toContain(page.status);
    expect(page.headers.get("location")).toContain("/login");
    await stopApp();
  }, 60_000);
});

describe("(a) threshold 1, the live state: one owner signs, a non-owner executes", () => {
  it("adds a test owner at threshold 1 (fork only), signs and executes through the app", async () => {
    await rpc("evm_revert", [snapshot]);
    snapshot = (await rpc("evm_snapshot")) as Hex;
    expect(await pc.readContract({ address: SAFE, abi: SAFE_ABI, functionName: "getThreshold" })).toBe(1n);
    await asSafe(encodeFunctionData({ abi: SAFE_ABI, functionName: "addOwnerWithThreshold", args: [KA.address, 1n] }));

    await startApp();
    await login();
    const created = await call("POST", "/api/proposals", { chainId: 964, safe: SAFE, nonce: "21", title: "smoke open", calls: calls.map(callToJson) });
    expect(created.status).toBe(201);
    expect(created.json.safeTxHash).toBe(GOLDEN);

    const before = await clientVerify(KC.address);
    expect(before.v.hashOk).toBe(true);
    expect(before.v.onchainHash).toBe(GOLDEN);
    expect(before.v.canExecute).toBe(false);

    const s = await call("POST", `/api/proposals/${GOLDEN}/signatures`, { signature: await sign712(KA), kind: "eip712", signer: KA.address });
    expect(s.status).toBe(201);

    const { v } = await clientVerify(KC.address);
    expect(v.count).toBe(1);
    expect(v.canExecute).toBe(true);
    const { receipt } = await execAs(KC, v.signatureBytes!);
    expect(receipt.status).toBe("success");
    await checkStateAfter();

    // No execution report is posted: the server finds ExecutionSuccess(safeTxHash) on its own.
    const g = await call("GET", `/api/proposals/${GOLDEN}`);
    expect(g.json.state).toBe("executed");
    expect((g.json.proposal as { executedTxHash: string }).executedTxHash).toBe(receipt.transactionHash);
    await stopApp();
  }, 180_000);
});

describe("(b) after the switch: 3 test signers, threshold 2", () => {
  it("1 signature cannot execute, 2 can; the server rejects bad input", async () => {
    await rpc("evm_revert", [snapshot]);
    snapshot = (await rpc("evm_snapshot")) as Hex;

    // Fork only: swap owners for K1, K2, K3 and remove the rest, then threshold 2.
    const live = await owners();
    const keys = [K1.address, K2.address, K3.address];
    for (let i = 0; i < keys.length && i < live.length; i++)
      await asSafe(encodeFunctionData({ abi: SAFE_ABI, functionName: "swapOwner", args: [await prevOf(live[i]), live[i], keys[i]] }));
    for (const o of live.slice(keys.length))
      await asSafe(encodeFunctionData({ abi: SAFE_ABI, functionName: "removeOwner", args: [await prevOf(o), o, 1n] }));
    await asSafe(encodeFunctionData({ abi: SAFE_ABI, functionName: "changeThreshold", args: [2n] }));
    expect(new Set(await owners())).toEqual(new Set(keys));
    expect(await pc.readContract({ address: SAFE, abi: SAFE_ABI, functionName: "getThreshold" })).toBe(2n);

    await startApp();
    await login();

    // wrong nonce: 20 is used
    const wrongNonce = await call("POST", "/api/proposals", { chainId: 964, safe: SAFE, nonce: "20", calls: calls.map(callToJson) });
    expect(wrongNonce.status).toBe(400);
    expect(String(wrongNonce.json.error)).toMatch(/already used/);

    const created = await call("POST", "/api/proposals", { chainId: 964, safe: SAFE, nonce: "21", calls: calls.map(callToJson) });
    expect(created.json.safeTxHash).toBe(GOLDEN);

    // non-owner
    const nonOwner = await call("POST", `/api/proposals/${GOLDEN}/signatures`, { signature: await sign712(KC), kind: "eip712" });
    expect(nonOwner.status).toBe(403);
    // wrong hash: an owner signature over nonce 22
    const wrongHash = await call("POST", `/api/proposals/${GOLDEN}/signatures`, { signature: await sign712(K1, 22n), kind: "eip712", signer: K1.address });
    expect(wrongHash.status).toBe(400);
    const wrongHashNoSigner = await call("POST", `/api/proposals/${GOLDEN}/signatures`, { signature: await sign712(K1, 22n), kind: "eip712" });
    expect(wrongHashNoSigner.status).toBe(403);

    // K1 signs (EIP-712)
    const s1 = await call("POST", `/api/proposals/${GOLDEN}/signatures`, { signature: await sign712(K1), kind: "eip712", signer: K1.address });
    expect(s1.status).toBe(201);
    const dup = await call("POST", `/api/proposals/${GOLDEN}/signatures`, { signature: await sign712(K1), kind: "eip712", signer: K1.address });
    expect(dup.status).toBe(409);

    // 1 signature: blocked in the client, and a direct exec reverts
    const one = await clientVerify(KC.address);
    expect(one.v.count).toBe(1);
    expect(one.v.canExecute).toBe(false);
    expect(one.v.signatureBytes).toBeNull();
    const k1sig = (one.json.signatures as { signature: Hex }[])[0].signature;
    await expect(
      pc.simulateContract({ account: KC, address: SAFE, abi: SAFE_ABI, functionName: "execTransaction", args: [...safeTxArgs(one.tx), k1sig] }),
    ).rejects.toThrow(/GS020/);

    // a changed database row: the server and the client both refuse it
    const db = new DatabaseSync(dbPath);
    const orig = (db.prepare("SELECT tx_data FROM proposals WHERE safe_tx_hash = ?").get(GOLDEN) as { tx_data: string }).tx_data;
    const at = orig.lastIndexOf("0de0b6b3a7640000");
    const tampered = `${orig.slice(0, at)}1bc16d674ec80000${orig.slice(at + 16)}`;
    expect(tampered).not.toBe(orig);
    db.prepare("UPDATE proposals SET tx_data = ? WHERE safe_tx_hash = ?").run(tampered, GOLDEN);
    const t = await call("POST", `/api/proposals/${GOLDEN}/signatures`, { signature: await sign712(K2), kind: "eip712", signer: K2.address });
    expect(t.status).toBe(409);
    const tv = await clientVerify(KC.address);
    expect(tv.v.hashOk).toBe(false);
    expect(tv.v.canExecute).toBe(false);
    db.prepare("UPDATE proposals SET tx_data = ? WHERE safe_tx_hash = ?").run(orig, GOLDEN);
    db.close();

    // K2 signs with the eth_sign form (personal_sign over the hash): stored with v + 4
    const raw = await K2.signMessage({ message: { raw: GOLDEN } });
    const s2 = await call("POST", `/api/proposals/${GOLDEN}/signatures`, { signature: raw, kind: "eth_sign", signer: K2.address });
    expect(s2.status).toBe(201);
    const v2 = Number.parseInt(String(s2.json.signature).slice(-2), 16);
    expect([31, 32]).toContain(v2);

    // The Safe itself accepts the eth_sign entry: checkSignatures with K1 + K2 does not revert.
    const two = await clientVerify(KC.address);
    expect(two.v.count).toBe(2);
    expect(two.v.canExecute).toBe(true);
    await pc.readContract({
      address: SAFE,
      abi: parseAbi(["function checkSignatures(bytes32 dataHash, bytes data, bytes signatures) view"]),
      functionName: "checkSignatures",
      args: [GOLDEN, "0x", two.v.signatureBytes!],
    });

    // An on-chain approveHash entry (v = 1) also counts: K1 signature + K3 approval.
    const w3 = wallet(K3);
    const ah = await w3.writeContract({ address: SAFE, abi: SAFE_ABI, functionName: "approveHash", args: [GOLDEN] });
    await pc.waitForTransactionReceipt({ hash: ah });
    const three = await clientVerify(KC.address);
    expect(three.v.approvals).toEqual([K3.address]);
    expect(three.v.count).toBe(3);
    const k1k3 = [
      { s: K1.address, d: k1sig },
      { s: K3.address, d: approvedHashSignature(K3.address) },
    ].sort((a, b) => (BigInt(a.s) < BigInt(b.s) ? -1 : 1));
    await pc.readContract({
      address: SAFE,
      abi: parseAbi(["function checkSignatures(bytes32 dataHash, bytes data, bytes signatures) view"]),
      functionName: "checkSignatures",
      args: [GOLDEN, "0x", concatHex(k1k3.map((x) => x.d))],
    });

    // execute with 2 signatures (the first 2 confirmations by owner address), from a non-owner
    const ex = await clientVerify(KC.address);
    const { hash, receipt } = await execAs(KC, ex.v.signatureBytes!);
    expect(receipt.status).toBe("success");
    const rec = await call("POST", `/api/proposals/${GOLDEN}/execution`, { txHash: hash });
    expect(rec.status).toBe(200);
    await checkStateAfter();
    const g = await call("GET", `/api/proposals/${GOLDEN}`);
    expect(g.json.state).toBe("executed");

    // after execution: signing is refused
    const late = await call("POST", `/api/proposals/${GOLDEN}/signatures`, { signature: await sign712(K3), kind: "eip712" });
    expect(late.status).toBe(409);
    await stopApp();
  }, 300_000);
});

describe("stale detection", () => {
  it("a proposal whose nonce was used by another tx is stale", async () => {
    await rpc("evm_revert", [snapshot]);
    snapshot = (await rpc("evm_snapshot")) as Hex;
    await asSafe(encodeFunctionData({ abi: SAFE_ABI, functionName: "addOwnerWithThreshold", args: [KA.address, 1n] }));
    await startApp();
    await login();
    await call("POST", "/api/proposals", { chainId: 964, safe: SAFE, nonce: "21", calls: calls.map(callToJson) });
    // another tx at nonce 21: a single call that sets only the borrow cap
    const other = buildSafeTx(964, [calls[6]], NONCE);
    const h = safeTxHashes(964, SAFE, other).safeTxHash;
    const sig = normalizeSignature(await KA.signTypedData(safeTxTypedData(964, SAFE, other)), "eip712");
    const w = wallet(KC);
    const tx = await w.writeContract({ address: SAFE, abi: SAFE_ABI, functionName: "execTransaction", args: [...safeTxArgs(other), sig] });
    expect((await pc.waitForTransactionReceipt({ hash: tx })).status).toBe("success");
    expect(h).not.toBe(GOLDEN);
    const g = await call("GET", `/api/proposals/${GOLDEN}`);
    expect(g.json.state).toBe("stale");
    await stopApp();
  }, 180_000);
});
