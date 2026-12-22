import { NextResponse } from "next/server";

import { handle } from "@/lib/server/http";
import { clientKey, readLimiter } from "@/lib/server/ratelimit";
import { getProposal } from "@/lib/server/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ hash: string }> }) {
  if (!readLimiter.reserve(clientKey(req.headers))) return NextResponse.json({ error: "too many requests, wait a minute" }, { status: 429 });
  const { hash } = await params;
  return handle(() => getProposal(hash), 200, req);
}
