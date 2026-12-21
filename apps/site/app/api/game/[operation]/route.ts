import { handleGame } from "../../../../lib/game/runtime.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ operation: string }> };

export async function GET(request: Request, { params }: Context) {
  return handleGame(request, (await params).operation);
}

export const POST = GET;
