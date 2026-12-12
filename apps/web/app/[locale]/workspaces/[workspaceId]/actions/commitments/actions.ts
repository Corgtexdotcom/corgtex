"use server";

import { randomUUID } from "node:crypto";
import { AppError, requireWorkspaceMembership, submitCommitment } from "@corgtex/domain";
import { requirePageActor } from "@/lib/auth";
import { enforceDemoGuard } from "@/lib/demo-guard";
import { refresh } from "../../action-utils";

export type CommitmentResult =
  | { status: "saved"; requestId: string }
  | { status: "invalid" | "conflict" | "unavailable" | "failed" };

function field(data: FormData, name: string) {
  const value = data.get(name);
  return typeof value === "string" ? value.trim() : "";
}

export async function saveCommitment(data: FormData): Promise<CommitmentResult> {
  if (process.env.CORGTEX_COMMITMENTS !== "1") return { status: "unavailable" };
  const actor = await requirePageActor();
  const workspaceId = field(data, "workspaceId");
  const requestId = field(data, "requestId");
  const kind = field(data, "kind");
  const terms = field(data, "terms");
  if (!workspaceId || !requestId) return { status: "invalid" };
  if ((kind === "OFFER" || kind === "COUNTER") && (!terms || terms.length > 2000)) {
    return { status: "invalid" };
  }

  try {
    await requireWorkspaceMembership({ actor, workspaceId });
    await enforceDemoGuard(workspaceId);
    if (kind === "OFFER") {
      const title = field(data, "title");
      const partnerMemberId = field(data, "partnerMemberId");
      if (!title || title.length > 160 || !partnerMemberId) return { status: "invalid" };
      await submitCommitment(actor, { workspaceId, requestId, kind, partnerMemberId, title, terms });
    } else {
      const threadId = field(data, "threadId");
      const expectedVersion = Number(field(data, "expectedVersion"));
      if (!threadId || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
        return { status: "invalid" };
      }
      const target = { workspaceId, requestId, threadId, expectedVersion };
      if (kind === "COUNTER") {
        await submitCommitment(actor, { ...target, kind, terms });
      } else if (kind === "ACCEPT" || kind === "DECLINE" || kind === "WITHDRAW") {
        await submitCommitment(actor, { ...target, kind });
      } else {
        return { status: "invalid" };
      }
    }
  } catch (error) {
    if (error instanceof AppError) {
      if (error.status === 409) return { status: "conflict" };
      if (error.status === 400 || error.status === 422) return { status: "invalid" };
      if (error.status === 403 || error.status === 404) return { status: "unavailable" };
    }
    return { status: "failed" };
  }
  refresh(workspaceId);
  return { status: "saved", requestId: randomUUID() };
}
