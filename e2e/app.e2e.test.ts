/**
 * End-to-end test of the login flow, the home page and the wallet chain switch against the built
 * app (`pnpm build` first). It needs no chain: no route it calls reads the RPC, and the browser
 * tests use a mocked EIP-1193 wallet. The browser tests need Chrome (CHROME_PATH, or the default
 * install path) and are skipped without it.
 *
 *   pnpm e2e:app
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { type Browser, type Page, chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const PORT = Number(process.env.E2E_APP_PORT ?? 3100);
const APP = `http://127.0.0.1:${PORT}`;
const DEEP = "/safe/964/0x0000000000000000000000000000000000000001?tab=queue";
// Public anvil test accounts, used here only as well-formed addresses.
const PRESETS = [
  { chainId: 964, address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", label: "E2E_SECURE" },
  { chainId: 945, address: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", label: "E2E_TESTNET" },
];
const SAFES = [...PRESETS.map((s) => `${s.chainId}:${s.address}:${s.label}`), "964:0x1234:BROKEN"].join(",");
const password = `pw-${Math.random().toString(36).slice(2)}-${Date.now()}`;

let server: ChildProcess | null = null;
let dir = "";
let n = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "smol-safe-app-e2e-"));
  server = spawn("node_modules/.bin/next", ["start", "-p", String(PORT), "-H", "127.0.0.1"], {
    env: {
      ...process.env,
      DB_PATH: join(dir, "db.sqlite"),
      APP_PASSWORD: password,
      SESSION_SECRET: `${Math.random().toString(36)}${Math.random().toString(36)}${Date.now()}`,
      COOKIE_SECURE: "false",
      APP_ORIGIN: APP,
      TRUSTED_IP_HEADER: "x-real-ip",
      SAFES,
      BRANDING: "forge",
    },
    stdio: "ignore",
  });
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${APP}/login`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("app did not start");
});

afterAll(async () => {
  server?.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 500));
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** Logs in from a fresh client IP, so the login limit never trips. */
async function login(next?: string) {
  const r = await fetch(`${APP}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: APP, "x-real-ip": `10.1.0.${++n}` },
    body: JSON.stringify(next === undefined ? { password } : { password, next }),
  });
  expect(r.status).toBe(200);
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
  expect(cookie).toMatch(/^smol_session=/);
  return { cookie, json: (await r.json()) as { next?: string } };
}

describe("login keeps the destination", () => {
  it("a logged-out deep link goes to login with next, and login returns to it", async () => {
    const r = await fetch(`${APP}${DEEP}`, { redirect: "manual" });
    expect([307, 308]).toContain(r.status);
    const loc = new URL(r.headers.get("location")!, APP);
    expect(loc.origin).toBe(APP);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("next")).toBe(DEEP);

    expect((await fetch(loc)).status).toBe(200);

    const { cookie, json } = await login(loc.searchParams.get("next")!);
    expect(json.next).toBe(DEEP);
    const landed = await fetch(`${APP}${json.next}`, { headers: { cookie }, redirect: "manual" });
    expect(landed.status).toBe(200);
  });

  it("home needs no next", async () => {
    const r = await fetch(`${APP}/`, { redirect: "manual" });
    expect(new URL(r.headers.get("location")!, APP).search).toBe("");
    expect((await login()).json.next).toBe("/");
  });

  it.each([
    "//evil.example",
    "/\\evil.example",
    "https://evil.example/safe",
    "javascript:alert(1)",
    "/%2F%2Fevil.example",
    "/%5Cevil.example",
    "/safe\r\nLocation: http://evil.example",
    "/login",
    "/%6cogin",
    "/api%2Flogout",
  ])("a hostile next %j lands on /", async (next) => {
    expect((await login(next)).json.next).toBe("/");
  });

  it("the proxy drops a hostile path from next", async () => {
    const r = await fetch(`${APP}/%2F%2Fevil.example`, { redirect: "manual" });
    const loc = new URL(r.headers.get("location")!, APP);
    expect(loc.origin).toBe(APP);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("next")).toBeNull();
  });
});

describe("favicon", () => {
  it("the page links the inverted Forge icons and each one loads without a session", async () => {
    const html = await (await fetch(`${APP}/login`)).text();
    const links = [...html.matchAll(/<link[^>]+rel="(icon|apple-touch-icon)"[^>]*>/g)].map((m) => m[0]);
    const hrefs = links.map((l) => /href="([^"]+)"/.exec(l)![1]);
    expect(hrefs).toEqual(expect.arrayContaining(["/branding/forge/favicon.ico", "/branding/forge/favicon.svg", "/branding/forge/apple-touch-icon.png"]));
    expect(links.find((l) => l.includes("apple-touch-icon.png"))).toContain('rel="apple-touch-icon"');
    for (const [href, type] of [
      ["/branding/forge/favicon.ico", /image\/(x-icon|vnd\.microsoft\.icon)/],
      ["/branding/forge/favicon.svg", /image\/svg\+xml/],
      ["/branding/forge/apple-touch-icon.png", /image\/png/],
    ] as const) {
      const r = await fetch(`${APP}${href}`, { redirect: "manual" });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toMatch(type);
    }
  });
});

describe("known Safes from SAFES", () => {
  it("home lists each valid Safe as a labelled link that opens its page", async () => {
    const { cookie } = await login();
    const html = await (await fetch(`${APP}/`, { headers: { cookie } })).text();
    for (const s of PRESETS) {
      const href = `/safe/${s.chainId}/${s.address}`;
      expect(html).toContain(`href="${href}"`);
      expect(html).toContain(s.label);
      const page = await fetch(`${APP}${href}`, { headers: { cookie }, redirect: "manual" });
      expect(page.status).toBe(200);
    }
    // The bad entry is skipped; the page still renders.
    expect(html).not.toContain("BROKEN");
  });
});

const CHROME = [process.env.CHROME_PATH, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"].find(
  (p): p is string => !!p && existsSync(p),
);

/**
 * A mocked injected wallet: connected, on chain 0x1, with no 0x3c4 until added. Its switch error
 * for an unknown chain is the message-only one (no 4902) that some wallets send. Every request is
 * logged in window.__calls.
 */
function mockWallet(opts: { rejectSwitch: boolean; startDisconnected?: boolean; chainDelayMs?: number; switchAccountTo?: string }) {
  const w = window as unknown as Record<string, unknown>;
  const listeners: Record<string, ((v: unknown) => void)[]> = {};
  const calls: string[] = [];
  let chainId = "0x1";
  let connected = !opts.startDisconnected;
  const known = new Set(["0x1"]);
  w.__calls = calls;
  w.__chain = () => chainId;
  w.ethereum = {
    on: (ev: string, f: (v: unknown) => void) => (listeners[ev] ??= []).push(f),
    removeListener: (ev: string, f: (v: unknown) => void) => (listeners[ev] = (listeners[ev] ?? []).filter((g) => g !== f)),
    request: async ({ method, params }: { method: string; params?: { chainId: string }[] }) => {
      calls.push(method);
      switch (method) {
        case "eth_requestAccounts":
          connected = true;
          return ["0x70997970C51812dc3A010C7d01b50e0d17dc79C8"];
        case "eth_accounts":
          return connected ? ["0x70997970C51812dc3A010C7d01b50e0d17dc79C8"] : [];
        case "eth_chainId":
          // A slow chain answer after connect, as some wallets give.
          if (connected && opts.chainDelayMs) {
            // The user picks another account while the first chain answer is pending (once).
            const to = opts.switchAccountTo;
            opts.switchAccountTo = undefined;
            if (to) setTimeout(() => (listeners.accountsChanged ?? []).forEach((f) => f([to])), opts.chainDelayMs / 2);
            await new Promise((r) => setTimeout(r, opts.chainDelayMs));
          }
          return chainId;
        case "wallet_switchEthereumChain": {
          if (opts.rejectSwitch) throw Object.assign(new Error("User rejected the request."), { code: 4001 });
          const target = params![0].chainId;
          if (!known.has(target)) throw new Error(`Unrecognized chain ID ${target}. Try adding the chain using wallet_addEthereumChain first`);
          chainId = target;
          for (const f of listeners.chainChanged ?? []) f(chainId);
          return null;
        }
        case "wallet_addEthereumChain":
          known.add(params![0].chainId);
          return null;
        case "eth_getBalance":
          return "0x14d1120d7b160000"; // 1.5 TAO
        case "eth_gasPrice":
          return "0x2540be400"; // 10 gwei
        case "eth_blockNumber":
          return "0x1";
        default:
          throw Object.assign(new Error(`mock wallet: ${method} not supported`), { code: -32601 });
      }
    },
  };
}

describe.skipIf(!CHROME)("wallet chain switch in the browser (mocked EIP-1193 wallet)", () => {
  let browser: Browser;
  const SAFE_PAGE = `/safe/964/${PRESETS[0].address}`;

  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
  });
  afterAll(async () => {
    await browser?.close();
  });

  async function openSafePage(rejectSwitch: boolean, extra: { startDisconnected?: boolean; chainDelayMs?: number; switchAccountTo?: string } = {}): Promise<Page> {
    const ctx = await browser.newContext({ extraHTTPHeaders: { "x-real-ip": `10.2.0.${++n}` } });
    await ctx.addInitScript(mockWallet, { rejectSwitch, ...extra });
    const page = await ctx.newPage();
    await page.goto(`${APP}${SAFE_PAGE}`);
    await page.fill('input[type="password"]', password);
    await Promise.all([page.waitForURL(`${APP}${SAFE_PAGE}`), page.click('button[type="submit"]')]);
    return page;
  }

  it("a wallet on the wrong chain is switched with no click: switch fails, add, switch again, ends on 0x3c4", async () => {
    const page = await openSafePage(false);
    await page.waitForFunction(() => (window as unknown as { __chain: () => string }).__chain() === "0x3c4", null, { timeout: 15_000 });
    const calls = (await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)).filter((m) => m.startsWith("wallet_"));
    expect(calls).toEqual(["wallet_switchEthereumChain", "wallet_addEthereumChain", "wallet_switchEthereumChain"]);
    await expect(page.getByRole("button", { name: /Switch to Bittensor EVM/ }).count()).resolves.toBe(0);
    await page.getByText("The executing wallet pays the gas in TAO").waitFor({ timeout: 15_000 });
    await page.getByText("1.5 TAO").first().waitFor();
    await page.context().close();
  });

  it("a rejected switch leaves a Switch to Bittensor EVM button and does not retry", async () => {
    const page = await openSafePage(true);
    await page.getByRole("button", { name: /Switch to Bittensor EVM/ }).waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1_500);
    const calls = (await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)).filter((m) => m.startsWith("wallet_"));
    expect(calls).toEqual(["wallet_switchEthereumChain"]);
    await page.context().close();
  });

  it("an account change during connect wins over the connect result", async () => {
    const other = PRESETS[1].address;
    const page = await openSafePage(true, { startDisconnected: true, chainDelayMs: 800, switchAccountTo: other });
    await page.getByRole("button", { name: "Connect wallet" }).click();
    await page.getByRole("button", { name: /Switch to Bittensor EVM/ }).waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1_500);
    await expect(page.locator("header").innerText()).resolves.toContain(other);
    await page.context().close();
  });

  it("one connect with a slow chain answer makes one switch attempt, also after a reject", async () => {
    const page = await openSafePage(true, { startDisconnected: true, chainDelayMs: 800 });
    await page.getByRole("button", { name: "Connect wallet" }).click();
    await page.getByRole("button", { name: /Switch to Bittensor EVM/ }).waitFor({ timeout: 15_000 });
    await page.waitForTimeout(2_000);
    const calls = (await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)).filter((m) => m.startsWith("wallet_"));
    expect(calls).toEqual(["wallet_switchEthereumChain"]);
    await page.context().close();
  });
});
