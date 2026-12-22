import { type NextRequest, NextResponse } from "next/server";

import { loginAllowed, recordLoginFailure, recordLoginSuccess } from "@/lib/server/ratelimit";
import { SESSION_COOKIE, SESSION_TTL_MS, checkPassword, createSessionToken } from "@/lib/server/session";

export async function POST(req: NextRequest) {
  const key = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "direct";
  if (!loginAllowed(key)) return NextResponse.json({ error: "too many attempts, wait 15 minutes" }, { status: 429 });
  let password = "";
  try {
    const body = await req.json();
    password = typeof body?.password === "string" ? body.password : "";
  } catch {
    /* empty password fails below */
  }
  if (!password || !(await checkPassword(password))) {
    recordLoginFailure(key);
    return NextResponse.json({ error: "wrong password" }, { status: 401 });
  }
  recordLoginSuccess(key);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, await createSessionToken(), {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.COOKIE_SECURE !== "false",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
  return res;
}
