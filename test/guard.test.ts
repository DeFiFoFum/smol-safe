import { beforeAll, describe, expect, it } from "vitest";

import { createSessionToken } from "../src/lib/server/session";

const ORIGIN = "https://safe.example.org";
const HASH = "0x7cfd0840dab517160ec0912428080d774cc760ec817abcc6aacb500e48312386";

beforeAll(() => {
  process.env.SESSION_SECRET = "s".repeat(40);
  process.env.APP_ORIGIN = ORIGIN;
  process.env.DB_PATH = ":memory:";
});

/** Calls each route handler directly, as if the proxy did not run. */
describe("route handlers check the session themselves", () => {
  const routes = async () => ({
    list: await import("../src/app/api/proposals/route"),
    one: await import("../src/app/api/proposals/[hash]/route"),
    cancel: await import("../src/app/api/proposals/[hash]/cancel/route"),
    sigs: await import("../src/app/api/proposals/[hash]/signatures/route"),
    exec: await import("../src/app/api/proposals/[hash]/execution/route"),
  });
  const params = { params: Promise.resolve({ hash: HASH }) };
  const post = (cookie?: string, origin = ORIGIN) =>
    new Request(`${ORIGIN}/api/x`, {
      method: "POST",
      headers: { "content-type": "application/json", origin, ...(cookie ? { cookie } : {}) },
      body: "{}",
    });

  it("refuses every API route without a valid session", async () => {
    const r = await routes();
    const { NextRequest } = await import("next/server");
    const get = (cookie?: string) => new NextRequest(`${ORIGIN}/api/proposals?chainId=964&safe=${HASH.slice(0, 42)}`, { headers: cookie ? { cookie } : {} });
    for (const cookie of [undefined, "smol_session=1.abc", `smol_session=${Date.now() - 1}.00`]) {
      expect((await r.list.GET(get(cookie))).status).toBe(401);
      expect((await r.list.POST(new NextRequest(post(cookie)))).status).toBe(401);
      expect((await r.one.GET(new Request(`${ORIGIN}/api/proposals/${HASH}`, { headers: cookie ? { cookie } : {} }), params)).status).toBe(401);
      expect((await r.cancel.POST(post(cookie), params)).status).toBe(401);
      expect((await r.sigs.POST(post(cookie), params)).status).toBe(401);
      expect((await r.exec.POST(post(cookie), params)).status).toBe(401);
    }
  });

  it("refuses a mutation from another origin even with a session", async () => {
    const r = await routes();
    const cookie = `smol_session=${await createSessionToken()}`;
    expect((await r.sigs.POST(post(cookie, "https://evil.example"), params)).status).toBe(403);
    expect((await r.cancel.POST(post(cookie, "https://evil.example"), params)).status).toBe(403);
    // with a session and the right origin, the request reaches the service (no such proposal)
    expect((await r.sigs.POST(post(cookie), params)).status).toBe(404);
  });
});
