import { guarded } from "@/lib/server/guard";
import { jsonBody } from "@/lib/server/http";
import { recordExecution } from "@/lib/server/service";

export async function POST(req: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  return guarded(req, async () => recordExecution(hash, await jsonBody(req, 4_096)));
}
