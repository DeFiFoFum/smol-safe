import { handle } from "@/lib/server/http";
import { getProposal } from "@/lib/server/service";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  return handle(() => getProposal(hash));
}
