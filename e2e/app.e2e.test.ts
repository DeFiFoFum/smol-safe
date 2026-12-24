/**
 * End-to-end test of the login flow and the home page against the built app (`pnpm build`
 * first). It needs no chain: no route it calls reads the RPC.
 *
 *   pnpm e2e:app
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
