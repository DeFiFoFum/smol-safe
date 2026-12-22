import { NextResponse } from "next/server";

import { guarded } from "@/lib/server/guard";
import { clientKey, readLimiter } from "@/lib/server/ratelimit";
import { getProposal } from "@/lib/server/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ hash: string }> }) {
  if (!readLimiter.reserve(clientKey(req.headers))) return NextResponse.json({ error: "too many requests, wait a minute" }, { status: 429 });
  const { hash } = await params;
  return guarded(req, () => getProposal(hash));
}
