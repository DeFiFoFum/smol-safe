import { type NextRequest, NextResponse } from "next/server";

import { SESSION_COOKIE, verifySessionToken } from "./lib/server/session";

/** The largest request body any route accepts. Routes set smaller limits of their own. */
const MAX_BODY_BYTES = 1_048_576;

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function appOrigin(): string | null {
  try {
    return process.env.APP_ORIGIN ? new URL(process.env.APP_ORIGIN).origin : null;
  } catch {
    return null;
  }
}

/**
 * Every mutation (login and logout too) must come from APP_ORIGIN and declare a body size
 * within the limit. Every page and API route needs a valid session, except login.
 */
export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (!SAFE_METHODS.has(req.method)) {
    const origin = appOrigin();
    if (!origin) return NextResponse.json({ error: "APP_ORIGIN is not set" }, { status: 500 });
    if (req.headers.get("origin") !== origin) return NextResponse.json({ error: "bad origin" }, { status: 403 });
    const len = req.headers.get("content-length");
    if (len === null && req.headers.get("transfer-encoding")) return NextResponse.json({ error: "content-length required" }, { status: 411 });
    if (Number(len ?? "0") > MAX_BODY_BYTES) return NextResponse.json({ error: "body too large" }, { status: 413 });
  }
  if (pathname === "/login" || pathname === "/api/login") return NextResponse.next();
  if (await verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
  if (pathname.startsWith("/api/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|branding/).*)"],
};
