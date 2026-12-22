import { afterEach, describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";

import { castCommands } from "../src/lib/cli";
import { creatorMessage, recoverCreator } from "../src/lib/creator";
import { buildSafeTx, sameSafeTx } from "../src/lib/safe";
import { semaphore } from "../src/lib/server/env";
import { HttpError } from "../src/lib/server/errors";
import { handle, isJsonContentType, jsonBody, redact } from "../src/lib/server/http";
import { clientKey, createLimiter } from "../src/lib/server/ratelimit";

const SAFE = "0xE6219A7EbD0bF03e06991e5dc52385135A2dD14E";
const HASH = "0x7cfd0840dab517160ec0912428080d774cc760ec817abcc6aacb500e48312386";
const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";

describe("login limiter", () => {
  it("reserves synchronously: 100 concurrent attempts from one key pass only 5", async () => {
    const l = createLimiter({ max: 5, windowMs: 60_000, maxKeys: 100 });
    const results = await Promise.all(Array.from({ length: 100 }, async () => l.reserve("a")));
    expect(results.filter(Boolean)).toHaveLength(5);
  });

  it("one key at its limit does not block another key (no global lockout)", () => {
    const l = createLimiter({ max: 5, windowMs: 60_000, maxKeys: 100 });
    for (let i = 0; i < 50; i++) l.reserve(`attacker-${i % 10}`);
    expect(l.reserve("signer")).toBe(true);
  });

  it("expires attempts after the window and resets on success", () => {
    const l = createLimiter({ max: 2, windowMs: 1_000, maxKeys: 100 });
    expect(l.reserve("a", 0)).toBe(true);
    expect(l.reserve("a", 1)).toBe(true);
    expect(l.reserve("a", 2)).toBe(false);
    expect(l.reserve("a", 1_500)).toBe(true);
    l.reset("a");
    expect(l.reserve("a", 1_501)).toBe(true);
  });

  it("bounds the key map, fails closed when full and never evicts an active throttle", () => {
    const l = createLimiter({ max: 5, windowMs: 60_000, maxKeys: 1_000 });
    for (let i = 0; i < 5; i++) l.reserve("victim-throttled", 0);
    expect(l.reserve("victim-throttled", 1)).toBe(false);
    for (let i = 0; i < 20_000; i++) l.reserve(`k${i}`, 2);
    expect(l.size()).toBeLessThanOrEqual(1_000);
    expect(l.reserve("brand-new", 3)).toBe(false);
    expect(l.reserve("victim-throttled", 4)).toBe(false);
    expect(l.reserve("brand-new", 70_000)).toBe(true);
    const e = createLimiter({ max: 5, windowMs: 10, maxKeys: 10 });
    for (let i = 0; i < 10; i++) e.reserve(`old${i}`, 0);
    e.reserve("new", 100);
    expect(e.size()).toBe(1);
  });
});

describe("client key", () => {
  afterEach(() => {
    delete process.env.TRUSTED_IP_HEADER;
  });
  it("uses the trusted header only", () => {
    const h = new Headers({ "x-forwarded-for": "6.6.6.6, 10.0.0.1", "x-real-ip": "10.0.0.2" });
    expect(clientKey(h)).toBe("shared");
    process.env.TRUSTED_IP_HEADER = "x-forwarded-for";
    expect(clientKey(h)).toBe("10.0.0.1");
    process.env.TRUSTED_IP_HEADER = "x-real-ip";
    expect(clientKey(h)).toBe("10.0.0.2");
  });
});

describe("errors", () => {
  it("redacts URLs and credentials", () => {
    const m = redact('HTTP request failed. URL: https://rpc.example.com/v1/abcdef123456?apikey=SECRET Details: token=XYZ Bearer abc.def');
    expect(m).not.toMatch(/example|abcdef|SECRET|XYZ|abc\.def/);
  });

  it("an unexpected error returns a generic 500 with an incident id and no URL", async () => {
    const r = await handle(async () => {
      throw new Error("HTTP request failed. URL: https://rpc.example.com/key-123456 Status: 500");
    });
    expect(r.status).toBe(500);
    const j = await r.json();
    expect(j.error).toBe("internal error");
    expect(j.incident).toMatch(/^[0-9a-f]{8}$/);
    expect(JSON.stringify(j)).not.toMatch(/example|key-123456/);
  });

  it("a known error keeps its status and message", async () => {
    const r = await handle(async () => {
      throw new HttpError(403, "not an owner");
    });
    expect(r.status).toBe(403);
    expect((await r.json()).error).toBe("not an owner");
  });
});

describe("request bodies", () => {
  it("checks the media type exactly", () => {
    expect(isJsonContentType("application/json")).toBe(true);
    expect(isJsonContentType("application/json; charset=utf-8")).toBe(true);
    expect(isJsonContentType("text/plain; foo=application/json")).toBe(false);
    expect(isJsonContentType("application/jsonx")).toBe(false);
    expect(isJsonContentType(null)).toBe(false);
  });

  it("stops reading past the limit, also without a content-length", async () => {
    const big = new ReadableStream({
      start(c) {
        for (let i = 0; i < 100; i++) c.enqueue(new TextEncoder().encode("x".repeat(1_000)));
        c.close();
      },
    });
    const req = new Request("http://x/", { method: "POST", headers: { "content-type": "application/json" }, body: big, duplex: "half" } as RequestInit);
    await expect(jsonBody(req, 4_096)).rejects.toMatchObject({ status: 413 });
    const declared = new Request("http://x/", { method: "POST", headers: { "content-type": "application/json", "content-length": "999999" }, body: "{}" });
    await expect(jsonBody(declared, 4_096)).rejects.toMatchObject({ status: 413 });
    const ok = new Request("http://x/", { method: "POST", headers: { "content-type": "application/json" }, body: '{"a":1}' });
    expect(await jsonBody(ok, 4_096)).toEqual({ a: 1 });
    const plain = new Request("http://x/", { method: "POST", headers: { "content-type": "text/plain; foo=application/json" }, body: "{}" });
    await expect(jsonBody(plain, 4_096)).rejects.toMatchObject({ status: 415 });
  });
});

describe("creator proof", () => {
  it("binds the creator to chain, Safe and safeTxHash", async () => {
    const a = privateKeyToAccount(KEY);
    const sig = await a.signMessage({ message: creatorMessage(964, SAFE, HASH) });
    expect(await recoverCreator(964, SAFE, HASH, sig)).toBe(a.address);
    expect(await recoverCreator(945, SAFE, HASH, sig)).not.toBe(a.address);
    expect(await recoverCreator(964, SAFE, `0x${"00".repeat(32)}`, sig)).not.toBe(a.address);
  });
});

describe("tx identity", () => {
  it("a different nonce is a different tx", () => {
    const c = [{ to: SAFE, value: 0n, data: "0x" }] as const;
    const a = buildSafeTx(964, [...c], 21n);
    expect(sameSafeTx(a, buildSafeTx(964, [...c], 21n))).toBe(true);
    expect(sameSafeTx(a, buildSafeTx(964, [...c], 22n))).toBe(false);
  });

  it("the cast command has the exact arguments", () => {
    const tx = buildSafeTx(964, [{ to: SAFE, value: 5n, data: "0xabcd" }], 21n);
    const c = castCommands(964, SAFE, tx);
    expect(c.safeTxHash).toContain(`${SAFE} 5 0xabcd 0 0 0 0 0x0000000000000000000000000000000000000000 0x0000000000000000000000000000000000000000 21`);
    expect(c.safeTxHash).toContain("https://lite.chain.opentensor.ai");
  });
});

describe("RPC concurrency bound", () => {
  it("never runs more than the bound at once", async () => {
    const slot = semaphore(3);
    let active = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 20 }, () =>
        slot(async () => {
          active++;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 2));
          active--;
        }),
      ),
    );
    expect(peak).toBe(3);
  });
});

describe("startup checks", async () => {
  const { startupProblems } = await import("../src/lib/server/startup");
  const good = { APP_PASSWORD: "x", SESSION_SECRET: "s".repeat(32), APP_ORIGIN: "https://safe.example.org", NODE_ENV: "production", TRUSTED_IP_HEADER: "x-real-ip" };
  it("accepts a full production setup", () => expect(startupProblems(good)).toEqual([]));
  it("refuses production without TRUSTED_IP_HEADER unless ALLOW_SHARED_LIMIT=1", () => {
    expect(startupProblems({ ...good, TRUSTED_IP_HEADER: undefined }).join()).toMatch(/TRUSTED_IP_HEADER/);
    expect(startupProblems({ ...good, TRUSTED_IP_HEADER: undefined, ALLOW_SHARED_LIMIT: "1" })).toEqual([]);
  });
  it("refuses missing secrets and a bad origin", () => {
    expect(startupProblems({ ...good, APP_PASSWORD: "" }).length).toBe(1);
    expect(startupProblems({ ...good, SESSION_SECRET: "short" }).length).toBe(1);
    expect(startupProblems({ ...good, APP_ORIGIN: "https://safe.example.org/path" }).length).toBe(1);
  });
});

describe("bounded RPC work", async () => {
  const { singleFlight, withDeadline, currentSignal } = await import("../src/lib/server/context");

  it("rejects with 503 when the queue is full", async () => {
    const slot = semaphore(1, 2);
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const running = slot(() => hold);
    const waiting = [slot(async () => 1), slot(async () => 2)];
    await expect(slot(async () => 3)).rejects.toMatchObject({ status: 503 });
    expect(slot.queued()).toBe(2);
    release();
    await running;
    expect(await Promise.all(waiting)).toEqual([1, 2]);
  });

  it("drops queued work of an abandoned request and never runs it", async () => {
    const slot = semaphore(1, 10);
    let release!: () => void;
    const running = slot(() => new Promise<void>((r) => (release = r)));
    let ran = false;
    const ctl = new AbortController();
    const queued = slot(async () => {
      ran = true;
    }, ctl.signal);
    expect(slot.queued()).toBe(1);
    ctl.abort(new HttpError(499, "client closed the request"));
    await expect(queued).rejects.toMatchObject({ status: 499 });
    expect(slot.queued()).toBe(0);
    release();
    await running;
    expect(ran).toBe(false);
  });

  it("aborts the request signal at the deadline and when the client leaves", async () => {
    await expect(
      withDeadline(async () => {
        const s = currentSignal()!;
        await new Promise((r) => setTimeout(r, 50));
        expect(s.aborted).toBe(true);
        throw s.reason;
      }, { ms: 10 }),
    ).rejects.toMatchObject({ status: 503 });
    const ctl = new AbortController();
    const req = new Request("http://x/", { signal: ctl.signal });
    const p = withDeadline(
      () =>
        new Promise((_, reject) => {
          const s = currentSignal()!;
          s.addEventListener("abort", () => reject(s.reason));
        }),
      { request: req, ms: 10_000 },
    );
    ctl.abort();
    await expect(p).rejects.toMatchObject({ status: 499 });
  });

  it("returns the HttpError status even when viem wraps it", async () => {
    const wrapped = Object.assign(new Error("RPC Request failed"), { cause: Object.assign(new Error("x"), { cause: new HttpError(503, "server busy, try again") }) });
    const res = await handle(async () => {
      throw wrapped;
    });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("server busy, try again");
  });

  it("shares one scan between parallel callers", async () => {
    const sf = singleFlight<number>();
    let runs = 0;
    const work = () =>
      new Promise<number>((r) => {
        runs++;
        setTimeout(() => r(7), 5);
      });
    expect(await Promise.all([sf("a", work), sf("a", work), sf("a", work)])).toEqual([7, 7, 7]);
    expect(runs).toBe(1);
    await sf("a", work);
    expect(runs).toBe(2);
  });
});
