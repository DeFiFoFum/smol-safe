import type { NextResponse } from "next/server";

import { HttpError } from "./errors";
import { handle } from "./http";
import { SESSION_COOKIE, verifySessionToken } from "./session";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** The session cookie value from a Cookie header. */
export function sessionCookie(cookieHeader: string | null): string | undefined {
  for (const part of (cookieHeader ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === SESSION_COOKIE) return part.slice(i + 1).trim();
  }
  return undefined;
}

/**
 * The proxy checks these too. Each route handler checks them again, so a proxy bypass or a
 * matcher mistake cannot expose an API route: a valid session, and for a mutation an Origin
 * equal to APP_ORIGIN.
 */
export async function assertAllowed(req: Request): Promise<void> {
  if (!(await verifySessionToken(sessionCookie(req.headers.get("cookie"))))) throw new HttpError(401, "unauthorized");
  if (!SAFE_METHODS.has(req.method)) {
    let origin: string | null = null;
    try {
      origin = process.env.APP_ORIGIN ? new URL(process.env.APP_ORIGIN).origin : null;
    } catch {
      origin = null;
    }
    if (!origin || req.headers.get("origin") !== origin) throw new HttpError(403, "bad origin");
  }
}

/** handle() for a protected API route: the session and origin check runs first. */
export function guarded(req: Request, fn: () => Promise<unknown>, status = 200): Promise<NextResponse> {
  return handle(
    async () => {
      await assertAllowed(req);
      return fn();
    },
    status,
    req,
  );
}
