import { NextResponse } from "next/server";
import { z } from "zod";
import { AppError, listPractices } from "@corgtex/domain";
import { env } from "@corgtex/shared";
import { withWorkspaceRoute } from "@/lib/route-handler";
import { practiceFile } from "./record";

export const dynamic = "force-dynamic";

const query = z.strictObject({
  format: z.enum(["txt", "json"]),
  locale: z.enum(["en", "es"]),
  version: z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.int().max(2147483647)),
  phase: z.enum(["OPEN", "ACTIVE", "DECLINED", "STOPPED", "EXPIRED", "REVIEW"]),
});

const download = withWorkspaceRoute(async (req, { actor, workspaceId, params }) => {
  if (process.env.CORGTEX_PRACTICES !== "1") throw new AppError(404, "NOT_FOUND", "Practices are unavailable.");
  const { caseId } = params;
  const search = req.nextUrl.searchParams;
  const parsed = query.safeParse(Object.fromEntries(search));
  if (!z.uuid().safeParse(caseId).success || !parsed.success || search.size !== 4) {
    throw new AppError(400, "INVALID_INPUT", "Check the record, format, language, version and status.");
  }

  const { format, locale, version, phase } = parsed.data;
  // Always recompute effective status from membership and server time. A
  // deadline or loss of a seat can change authority without a new event.
  const board = await listPractices(actor, workspaceId, { caseId });
  const record = board.items[0];
  if (!record || record.caseId !== caseId || board.items.length !== 1) {
    throw new AppError(404, "NOT_FOUND", "Practice not found.");
  }
  if (record.version !== version || record.state.phase !== phase || record.events.length !== version
    || record.events.some((event, index) => event.version !== index + 1)) {
    throw new AppError(409, "VERSION_CONFLICT", "Reload the complete current record before downloading.");
  }

  const path = "/" + locale + "/workspaces/" + encodeURIComponent(workspaceId) + "/practices?case=" + caseId;
  const data = practiceFile(board, record, new URL(path, env.APP_URL).href, locale, format);
  return new NextResponse(data, { headers: {
    "Content-Type": (format === "json" ? "application/json" : "text/plain") + "; charset=utf-8",
    "Content-Disposition": 'attachment; filename="practice-' + caseId + "-v" + version + "." + format + '"',
    "Content-Language": locale,
    "X-Content-Type-Options": "nosniff",
  } });
});

export async function GET(...args: Parameters<typeof download>) {
  const response = await download(...args);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
