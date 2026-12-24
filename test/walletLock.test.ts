import { describe, expect, it } from "vitest";

import { createWalletLock } from "../src/lib/walletLock";

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

describe("wallet lock: a chain switch and a signature or transaction never overlap", () => {
  it("a request while a switch is pending is refused, and allowed after it settles", async () => {
    const lock = createWalletLock();
    const sw = deferred<string>();
    const switching = lock.runSwitch(() => sw.promise);
    expect(lock.busy()).toBe(true);
    await expect(lock.runRequest(async () => "signed")).rejects.toThrow(/chain switch is pending/);
    sw.resolve("switched");
    await expect(switching).resolves.toBe("switched");
    await expect(lock.runRequest(async () => "signed")).resolves.toBe("signed");
  });

  it("a switch while a request is open is blocked, and allowed after it settles", async () => {
    const lock = createWalletLock();
    const req = deferred<string>();
    const signing = lock.runRequest(() => req.promise);
    await expect(lock.runSwitch(async () => "switched")).resolves.toBe("blocked");
    req.resolve("signed");
    await signing;
    await expect(lock.runSwitch(async () => "switched")).resolves.toBe("switched");
  });

  it("a second switch while one is pending is blocked", async () => {
    const lock = createWalletLock();
    const sw = deferred<string>();
    const first = lock.runSwitch(() => sw.promise);
    await expect(lock.runSwitch(async () => "switched")).resolves.toBe("blocked");
    sw.resolve("switched");
    await first;
  });

  it("a failing switch or request releases the lock", async () => {
    const lock = createWalletLock();
    await expect(lock.runSwitch(async () => Promise.reject(new Error("rejected")))).rejects.toThrow("rejected");
    await expect(lock.runRequest(async () => Promise.reject(new Error("denied")))).rejects.toThrow("denied");
    expect(lock.busy()).toBe(false);
    expect(lock.openRequests()).toBe(0);
    await expect(lock.runRequest(async () => 1)).resolves.toBe(1);
  });

  it("idle() is true only with no switch and no open request", async () => {
    const lock = createWalletLock();
    expect(lock.idle()).toBe(true);
    const req = deferred<void>();
    const p = lock.runRequest(() => req.promise);
    expect(lock.idle()).toBe(false);
    req.resolve();
    await p;
    expect(lock.idle()).toBe(true);
  });
});
