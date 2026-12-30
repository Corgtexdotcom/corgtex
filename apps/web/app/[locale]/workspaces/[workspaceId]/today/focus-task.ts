import { resultSources, type ResultSources } from "@/components/TaskSources";
import type { WorldTask } from "@corgtex/domain";
import { queueEndpoint } from "./focus-order";

export type FocusDetail = {
  id: string;
  version: number;
  updatedAt: string;
  body: string | null;
  proposal?: WorldTask["proposal"];
  batches?: WorldTask["batches"];
  batchRevision?: string;
  practices?: WorldTask["practices"];
  practiceRevision?: string;
  reviews?: WorldTask["reviews"];
  agreement?: WorldTask["agreement"];
  invitations?: WorldTask["invitations"];
  hasPrivateNote?: boolean;
  canEdit: boolean;
  canDiscuss: boolean;
  canSuggest: boolean;
  draftScope: string;
  checklist: { done: number; total: number; next: string | null; nextId: string | null };
  discussionRevision: string;
  discussion: { id: string; author: string | null; mine: boolean; body: string; kind: string; resolved: boolean; sinceEdit: boolean }[];
};

type Changes = ResultSources & {
  appendNote?: string;
  expectedDiscussionRevision?: string;
  checklistItemId?: string;
  status?: "IN_PROGRESS" | "COMPLETED";
  completedVia?: string;
  title?: string;
  bodyMd?: string | null;
  dueAt?: string | null;
};

async function request(workspaceId: string, actionId: string, init: RequestInit, suffix = "") {
  const path = `${queueEndpoint(workspaceId)}/${encodeURIComponent(actionId)}${suffix}`;
  const response = await fetch(path, { cache: "no-store", redirect: "error", ...init })
    .catch(() => { throw new Error("unknown"); });
  if (response.status === 409) throw new Error("stale");
  if ([401, 403, 404].includes(response.status)) throw new Error("unavailable");
  if ([400, 422].includes(response.status)) throw new Error("invalid");
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) throw new Error("unknown");
  return response.json().catch(() => { throw new Error("unknown"); });
}

export type Suggestion = { draft: string; quote: string; reason: string; intent?: "comment" };

export async function suggestStep(workspaceId: string, task: FocusDetail, locale: string, signal: AbortSignal): Promise<Suggestion> {
  const result = await request(workspaceId, task.id, {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedVersion: task.version, expectedUpdatedAt: task.updatedAt, locale: locale === "es" ? "es" : "en",
      ...resultSources(task) }),
  }, "/suggest");
  if ((result?.intent !== undefined && result.intent !== "comment") ||
    ![result?.draft, result?.quote, result?.reason].every(value => typeof value === "string" && value.trim())) {
    throw new Error("unknown");
  }
  return result;
}

export async function loadFocusTask(workspaceId: string, actionId: string, signal: AbortSignal): Promise<FocusDetail> {
  const detail = await request(workspaceId, actionId, { signal });
  if (detail?.id !== actionId || !Number.isInteger(detail.version) || !Number.isFinite(Date.parse(detail.updatedAt))
    || !detail.checklist || !detail.discussionRevision || !Array.isArray(detail.discussion)) {
    throw new Error("unknown");
  }
  return detail;
}

async function write(workspaceId: string, actionId: string, method: "PATCH" | "POST", body: object) {
  const saved = await request(workspaceId, actionId, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  // A lost response may follow a successful commit. Never retry a reply automatically.
  if (saved?.ok !== true) throw new Error("unknown");
}

export function updateFocusTask(
  workspaceId: string, actionId: string, expectedVersion: number, changes: Changes, expectedUpdatedAt: string,
) {
  return write(workspaceId, actionId, "PATCH", { ...changes, expectedVersion, expectedUpdatedAt });
}

export function postFocusReply(
  workspaceId: string, actionId: string, kind: "question" | "call" | "comment", body: string,
  expectedVersion: number, expectedUpdatedAt: string, basis: ResultSources & { expectedDiscussionRevision: string },
) {
  return write(workspaceId, actionId, "POST", { kind, body: body.trim(), expectedVersion, expectedUpdatedAt, ...basis });
}
