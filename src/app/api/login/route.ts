import { type NextRequest, NextResponse } from "next/server";

import { safeNextPath } from "@/lib/next";
import { jsonBody } from "@/lib/server/http";
import { clientKey, loginLimiter } from "@/lib/server/ratelimit";
import { SESSION_COOKIE, SESSION_TTL_MS, checkPassword, createSessionToken } from "@/lib/server/session";

export async function POST(req: NextRequest) {
  const key = clientKey(req.headers);
  // Reserve the attempt before any await, so concurrent requests count.
  if (!loginLimiter.reserve(key)) return NextResponse.json({ error: "too many attempts, wait 15 minutes" }, { status: 429 });
  let password = "";
  let next: unknown;
  try {
    const body = await jsonBody(req, 4_096);
    password = typeof body.password === "string" ? body.password : "";
    next = body.next;
  } catch {
    /* an empty password fails below */
  }
  if (!password || !(await checkPassword(password))) return NextResponse.json({ error: "wrong password" }, { status: 401 });
  loginLimiter.reset(key);
  // The client navigates only to this validated path.
  const res = NextResponse.json({ ok: true, next: safeNextPath(next) });
  res.cookies.set(SESSION_COOKIE, await createSessionToken(), {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.COOKIE_SECURE !== "false",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
  return res;
}
