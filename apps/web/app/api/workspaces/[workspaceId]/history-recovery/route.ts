import { NextRequest, NextResponse } from "next/server";
import { AppError, listLegacyRecoveryCandidates, inspectLegacyRecovery, recoverLegacyArtifact, LEGACY_RECOVERY_KINDS, type LegacyRecoveryKind } from "@corgtex/domain";
import { resolveRequestActor } from "@/lib/auth";
import { handleRouteError } from "@/lib/http";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ workspaceId: string }> };
function selection(workspaceId: string, kind: unknown, id: unknown) {
  if (!LEGACY_RECOVERY_KINDS.includes(kind as LegacyRecoveryKind)
    || typeof id !== "string" || !id || id.length > 191) throw new AppError(400, "INVALID_INPUT", "Select a supported historical record.");
  return {workspaceId,kind:kind as LegacyRecoveryKind,id};
}
function proposalScope(kind: unknown, value: unknown) {
  if (value === undefined || value === null) return undefined;
  if (kind !== "Proposal" || value !== "OPEN_ONLY") {
    throw new AppError(400, "INVALID_INPUT", "Open-only recovery applies only to Proposals.");
  }
  return "OPEN_ONLY" as const;
}
/** Inspect metadata/fingerprint only; original private bodies never enter URLs or responses. */
export async function GET(request: NextRequest, context: Context) {
  try {
    const actor = await resolveRequestActor(request), {workspaceId} = await context.params;
    const query = request.nextUrl.searchParams;
    const kind = query.get("kind");
    const scope = proposalScope(kind, query.get("proposalScope"));
    const result = query.get("mode") === "candidates"
      ? await listLegacyRecoveryCandidates(actor, workspaceId, kind as LegacyRecoveryKind, query.get("cursor") ?? undefined, scope)
      : await inspectLegacyRecovery(actor, { ...selection(workspaceId, kind, query.get("id")), ...(scope ? { proposalScope: scope } : {}) });
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch(error) {return handleRouteError(error);}
}
export async function POST(request: NextRequest, context: Context) {
  try {
    const actor = await resolveRequestActor(request), {workspaceId} = await context.params;
    const body: unknown = await request.json().catch(()=>{throw new AppError(400,"INVALID_INPUT","Provide a recovery selection.");});
    if(!body || typeof body!=="object" || Array.isArray(body)) throw new AppError(400,"INVALID_INPUT","Provide a recovery selection.");
    const fields=body as Record<string,unknown>;
    const scope = proposalScope(fields.kind, fields.proposalScope);
    const recovered = await recoverLegacyArtifact(actor,{...selection(workspaceId,fields.kind,fields.id), ...(scope ? { proposalScope: scope } : {}),
      expectedFingerprint:String(fields.expectedFingerprint ?? ""),requestId:String(fields.requestId ?? ""),consent:fields.consent as "RESTORE_SELECTED_HISTORY"});
    const {rebuildRecoveredHistory} = await import("@/lib/legacy-recovery-projection");
    const projection = await rebuildRecoveredHistory(actor,workspaceId,recovered);
    return NextResponse.json({...recovered,projection},{headers:{"Cache-Control":"private, no-store"}});
  } catch(error) {return handleRouteError(error);}
}
