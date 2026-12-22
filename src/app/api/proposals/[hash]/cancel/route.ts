import { guarded } from "@/lib/server/guard";
import { jsonBody } from "@/lib/server/http";
import { cancelProposal } from "@/lib/server/service";

export async function POST(req: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  return guarded(req, async () => cancelProposal(hash, await jsonBody(req, 4_096)));
}
