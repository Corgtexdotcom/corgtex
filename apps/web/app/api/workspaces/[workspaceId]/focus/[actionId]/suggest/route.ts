import { NextResponse } from "next/server";
import { z } from "zod";
import { suggestFocusStep } from "@corgtex/domain";
import { checkApiDemoGuard } from "@/lib/demo-guard";
import { validateBody } from "@/lib/http";
import { withWorkspaceRoute } from "@/lib/route-handler";
import { focusSourceFields, requireLocalJson } from "../../input";

export const dynamic = "force-dynamic";

const request = z.strictObject({
  ...focusSourceFields,
  expectedVersion: z.int().positive(), expectedUpdatedAt: z.iso.datetime(), locale: z.enum(["en", "es"]),
});

export const POST = withWorkspaceRoute(async (req, { actor, workspaceId, params: { actionId } }) => {
  requireLocalJson(req);
  const input = await validateBody(req, request);
  await checkApiDemoGuard(workspaceId);
  const suggestion = await suggestFocusStep(actor, { workspaceId, actionId, ...input, signal: req.signal });
  return NextResponse.json(suggestion, { headers: { "Cache-Control": "private, no-store" } });
});
