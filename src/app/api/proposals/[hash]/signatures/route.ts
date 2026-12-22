import { handle, jsonBody } from "@/lib/server/http";
import { addSignature } from "@/lib/server/service";

export async function POST(req: Request, { params }: { params: Promise<{ hash: string }> }) {
  const { hash } = await params;
  return handle(async () => addSignature(hash, await jsonBody(req, 4_096)), 201, req);
}
