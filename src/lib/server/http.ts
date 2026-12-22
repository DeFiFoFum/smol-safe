import { NextResponse } from "next/server";

import { HttpError } from "./service";

export async function handle(fn: () => Promise<unknown>, status = 200): Promise<NextResponse> {
  try {
    return NextResponse.json(await fn(), { status, headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("request failed:", (e as Error).message);
    return NextResponse.json({ error: (e as Error).message || "internal error" }, { status: 500 });
  }
}

export async function jsonBody(req: Request): Promise<Record<string, unknown>> {
  if (!req.headers.get("content-type")?.includes("application/json")) throw new HttpError(415, "send application/json");
  const text = await req.text();
  if (text.length > 2_000_000) throw new HttpError(413, "body too large");
  try {
    const v = JSON.parse(text);
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}
