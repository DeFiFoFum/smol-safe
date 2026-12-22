import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { withDeadline } from "./context";
import { HttpError } from "./errors";

/** Removes URLs (an RPC URL can hold an API key) and credential-like parameters from a message. */
export function redact(message: string): string {
  return message
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "<url>")
    .replace(/\b(api[_-]?key|apikey|key|token|secret|password|auth)=([^\s&"']+)/gi, "$1=<redacted>")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer <redacted>");
}

/**
 * Known errors (HttpError) return their message. Any other error returns a generic 500 with an
 * incident id; the server log has the id and the redacted message.
 */
export async function handle(fn: () => Promise<unknown>, status = 200, request?: Request): Promise<NextResponse> {
  try {
    return NextResponse.json(await withDeadline(fn, { request }), { status, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    const known = httpErrorIn(e);
    if (known) return NextResponse.json({ error: redact(known.message) }, { status: known.status });
    const incident = randomUUID().slice(0, 8);
    console.error(`incident ${incident}: ${redact(String((e as Error)?.message ?? e)).split("\n")[0]}`);
    return NextResponse.json({ error: "internal error", incident }, { status: 500 });
  }
}

/** An HttpError in the error or its cause chain (viem wraps transport errors). */
function httpErrorIn(e: unknown): HttpError | null {
  for (let c = e, i = 0; c && i < 8; c = (c as { cause?: unknown }).cause, i++) if (c instanceof HttpError) return c;
  return null;
}

/** True if the Content-Type media type is exactly application/json (parameters allowed). */
export function isJsonContentType(value: string | null): boolean {
  if (!value) return false;
  return value.split(";")[0].trim().toLowerCase() === "application/json";
}

/** Reads at most maxBytes of the body as a stream, then parses it as a JSON object. */
export async function jsonBody(req: Request, maxBytes: number): Promise<Record<string, unknown>> {
  if (!isJsonContentType(req.headers.get("content-type"))) throw new HttpError(415, "send application/json");
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new HttpError(413, "body too large");
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpError(413, "body too large");
      }
      chunks.push(value);
    }
  }
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    const v = JSON.parse(text);
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}
