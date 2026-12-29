import { NextResponse } from "next/server";
import { parseLotReference } from "@/components/world/lot-reference";
import { commandWorld, readWorldLot, readClientReplyHistory, readAssignmentNote, readWorld, worldInboxSignal, readWorldUpdate, readWorldQuestion, readWorldTask, worldRequest } from "@corgtex/domain";
import { checkApiDemoGuard } from "@/lib/demo-guard";
import { validateBody } from "@/lib/http";
import { withWorkspaceRoute } from "@/lib/route-handler";
import { requireLocalJson } from "../focus/input";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

export const GET = withWorkspaceRoute(async (req, { actor, workspaceId }) => {
  const options = Object.fromEntries(req.nextUrl.searchParams);
  if (options.lot !== undefined) {
    const ref = req.nextUrl.searchParams.getAll("lot");
    const value = ref.length === 1 ? parseLotReference(ref[0])?.value : undefined;
    return NextResponse.json(await readWorldLot(actor, workspaceId, value), { headers });
  }
  if (options.clientReplies !== undefined) {
    return NextResponse.json(await readClientReplyHistory(actor, workspaceId, options), { headers });
  }
  if (options.handoff !== undefined) return NextResponse.json(await readAssignmentNote(actor, workspaceId, options.handoff), { headers });
  if (options.question !== undefined) return NextResponse.json(await readWorldQuestion(actor, workspaceId, options.question), { headers });
  if (options.part) return NextResponse.json(await readWorldUpdate(actor, workspaceId, options), { headers });
  if (options.task) return NextResponse.json(await readWorldTask(actor, workspaceId, options.task), { headers });
  if (options.signal === "1") {
    const { circleId, roleId, watch } = options;
    const role = circleId !== undefined || roleId !== undefined ? { circleId, roleId } : undefined;
    return NextResponse.json(await worldInboxSignal(actor, workspaceId, watch, role), { headers });
  }
  return NextResponse.json(await readWorld(actor, workspaceId, options), { headers });
});

export const POST = withWorkspaceRoute(async (req, { actor, workspaceId }) => {
  requireLocalJson(req);
  const input = await validateBody(req, worldRequest);
  await checkApiDemoGuard(workspaceId);
  return NextResponse.json(await commandWorld(actor, workspaceId, input), { headers });
});
