import { NextResponse } from "next/server";
import { AppError, listPractices, submitPractice, type PracticeCommand } from "@corgtex/domain";
import { env } from "@corgtex/shared";
import { withWorkspaceRoute } from "@/lib/route-handler";

export const dynamic = "force-dynamic";

function available() {
  if (process.env.CORGTEX_PRACTICES !== "1") throw new AppError(404, "NOT_FOUND", "Practices are unavailable.");
}

export const GET = withWorkspaceRoute(async (req, { actor, workspaceId }) => {
  available();
  const params = req.nextUrl.searchParams;
  const board = await listPractices(actor, workspaceId, {
    page: Number(params.get("page") ?? 1), caseId: params.get("case") ?? undefined,
    through: params.get("through") ?? undefined,
  });
  return NextResponse.json(board, { headers: { "Cache-Control": "private, no-store" } });
});

export const POST = withWorkspaceRoute(async (req, { actor, workspaceId }) => {
  available();
  const origin = req.headers.get("origin");
  if ((origin && origin !== new URL(env.APP_URL).origin) || req.headers.get("sec-fetch-site") === "cross-site") {
    throw new AppError(403, "FORBIDDEN", "Open this workspace to respond.");
  }
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new AppError(400, "INVALID_INPUT", "Use a JSON request.");
  }
  const body: PracticeCommand = await req.json().catch(() => {
    throw new AppError(400, "INVALID_INPUT", "Invalid JSON.");
  });
  // The domain validates a strict command. Identity, authority, time and resulting state are server-owned.
  return NextResponse.json(await submitPractice(actor, workspaceId, body), { headers: { "Cache-Control": "no-store" } });
});
