import type { NextRequest } from "next/server";
import { z } from "zod";
import { AppError } from "@corgtex/domain";
import { env } from "@corgtex/shared";

const revision = z.string().regex(/^[a-f0-9]{64}$/).optional();
export const focusSourceFields = {
  expectedBatchRevision: revision, expectedProposalRevision: revision, expectedPracticeRevision: revision,
};

export function requireLocalJson(request: NextRequest) {
  const origin = request.headers.get("origin");
  if ((origin && origin !== new URL(env.APP_URL).origin) || request.headers.get("sec-fetch-site") === "cross-site") {
    throw new AppError(403, "FORBIDDEN", "Open this workspace to respond.");
  }
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new AppError(400, "INVALID_INPUT", "Use a JSON request.");
  }
}
