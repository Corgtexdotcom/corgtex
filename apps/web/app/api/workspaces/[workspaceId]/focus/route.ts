import { NextResponse } from "next/server";
import { z } from "zod";
import { readActionFocus, setActionFocus } from "@corgtex/domain";
import { checkApiDemoGuard } from "@/lib/demo-guard";
import { validateBody } from "@/lib/http";
import { withWorkspaceRoute } from "@/lib/route-handler";
import { requireLocalJson } from "./input";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };
const move = z.strictObject({
  actionId: z.string().trim().min(1).max(191),
  expectedVersion: z.number().int().positive().max(2147483647),
  expectedUpdatedAt: z.iso.datetime(),
  expectedDiscussionRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  placement: z.enum(["NORMAL", "PRIORITY", "REMIND", "BACKLOG"]),
});

export const GET = withWorkspaceRoute(async (_req, { actor, workspaceId }) => {
  return NextResponse.json(await readActionFocus(actor, workspaceId), { headers });
});

export const PATCH = withWorkspaceRoute(async (req, { actor, workspaceId }) => {
  requireLocalJson(req);
  const input = await validateBody(req, move);
  await checkApiDemoGuard(workspaceId);
  return NextResponse.json(await setActionFocus(actor, workspaceId, input), { headers });
});
