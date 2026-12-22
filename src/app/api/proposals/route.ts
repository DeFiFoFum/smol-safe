import type { NextRequest } from "next/server";

import { handle, jsonBody } from "@/lib/server/http";
import { createProposal, listProposals } from "@/lib/server/service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  return handle(() => listProposals(q.get("chainId"), q.get("safe")));
}

export async function POST(req: NextRequest) {
  return handle(async () => createProposal(await jsonBody(req)), 201);
}
