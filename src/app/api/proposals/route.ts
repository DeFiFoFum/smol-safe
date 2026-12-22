import { type NextRequest, NextResponse } from "next/server";

import { handle, jsonBody } from "@/lib/server/http";
import { clientKey, proposalLimiter, readLimiter } from "@/lib/server/ratelimit";
import { createProposal, listProposals } from "@/lib/server/service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!readLimiter.reserve(clientKey(req.headers))) return NextResponse.json({ error: "too many requests, wait a minute" }, { status: 429 });
  const q = req.nextUrl.searchParams;
  return handle(() => listProposals(q.get("chainId"), q.get("safe"), q.get("limit"), q.get("offset")), 200, req);
}

export async function POST(req: NextRequest) {
  if (!proposalLimiter.reserve(clientKey(req.headers))) return NextResponse.json({ error: "too many proposals, wait an hour" }, { status: 429 });
  return handle(async () => createProposal(await jsonBody(req, 512_000)), 201, req);
}
