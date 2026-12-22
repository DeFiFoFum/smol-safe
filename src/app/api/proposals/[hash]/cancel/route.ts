import { handle, jsonBody } from "@/lib/server/http";
import { cancelProposal } from "@/lib/server/service";

export async function POST(req: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  return handle(async () => cancelProposal(hash, await jsonBody(req, 4_096)), 200, req);
}
