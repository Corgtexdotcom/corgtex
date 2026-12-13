import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AppError, searchPractices } from "@corgtex/domain";
import { env } from "@corgtex/shared";
import { withWorkspaceRoute } from "@/lib/route-handler";

export const dynamic = "force-dynamic";

const input = z.strictObject({
  query: z.string().max(160),
  page: z.int().min(1).max(99_999_999),
});

// Search may include sensitive words. Keep them out of URLs, history and referrers.
async function readInput(req: NextRequest) {
  const invalid = () => new AppError(400, "INVALID_INPUT", "Check the search and page.");
  const stream = req.body?.getReader();
  if (!stream || req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") throw invalid();
  let size = 0;
  const decoder = new TextDecoder();
  let raw = "";
  for (;;) {
    const part = await stream.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > 2048) {
      await stream.cancel();
      throw invalid();
    }
    raw += decoder.decode(part.value, { stream: true });
  }
  try {
    return input.parse(JSON.parse(raw + decoder.decode()));
  } catch {
    throw invalid();
  }
}

const search = withWorkspaceRoute(async (req, { actor, workspaceId }) => {
  if (process.env.CORGTEX_MEMBER_HOME !== "1" || process.env.CORGTEX_PRACTICES !== "1") {
    throw new AppError(404, "NOT_FOUND", "Practice search is unavailable.");
  }
  const origin = req.headers.get("origin");
  if ((origin && origin !== new URL(env.APP_URL).origin) || req.headers.get("sec-fetch-site") === "cross-site") {
    throw new AppError(403, "FORBIDDEN", "Open this workspace to search.");
  }
  return NextResponse.json(await searchPractices(actor, workspaceId, await readInput(req)));
});

export async function POST(...args: Parameters<typeof search>) {
  const response = await search(...args);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
