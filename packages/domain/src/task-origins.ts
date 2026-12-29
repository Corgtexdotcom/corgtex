import type { Prisma } from "@prisma/client";
import { prisma, type AppActor } from "@corgtex/shared";
import { readableArtifactIds } from "./source-lineage";

type Tx = Prisma.TransactionClient;

// Keep explicit origins on the Action's creation receipts. Merged Actions
// may have several. The caller must admit the task and each source separately.
export const batchPrefix = "world-batch:";
export const replyPrefix = "world-reply:";
export const shortagePrefix = "world-shortage:";
export const practicePrefix = "practice:";

// A shared Action does not share the reviewer's bookmark. Only the publisher
// may resolve it, and the checkpoint still needs its own current access check.
export const reviewPrefix = (userId: string) => "agent-review:" + userId + ":";

type Source = { sourceGroupId: string | null };
function sourceIds(rows: Source[], prefix: string) {
  return rows.flatMap(({ sourceGroupId }) => sourceGroupId?.startsWith(prefix) ? [sourceGroupId.slice(prefix.length)] : []);
}

function groupReplies(rows: Source[]) {
  // A merged task may refer to different replies on the same request.
  const versions = new Map<string, Set<number>>();
  for (const value of sourceIds(rows, replyPrefix)) {
    const [batchId, version] = value.split(":");
    if (!Number.isSafeInteger(Number(version)) || Number(version) < 1) continue;
    const group = versions.get(batchId) ?? new Set<number>();
    group.add(Number(version));
    versions.set(batchId, group);
  }
  return new Map([...versions].map(([id, group]) => [id, [...group].sort((a, b) => b - a)]));
}

export async function taskOrigins(workspaceId: string, actionId: string, actor: AppActor, db: Tx = prisma) {
  const rows = await db.actionCreationSource.findMany({
    where: { workspaceId, actionId, sourceType: "WEB_REQUEST", sourceGroupId: { not: null } },
    select: { sourceGroupId: true },
  });
  const ids = (prefix: string) => sourceIds(rows, prefix);
  const replyVersions = groupReplies(rows);
  return {
    batches: [...new Set([...ids(batchPrefix), ...ids(shortagePrefix), ...replyVersions.keys()])],
    replyVersions, practices: ids(practicePrefix),
    reviews: actor.kind === "user" ? ids(reviewPrefix(actor.user.id)) : [],
  };
}

// Pin open investigations independently of the six most recent follow-ups.
// The same action may cover several shipments after a merge.
export async function openShortages(tx: Tx, actor: AppActor, workspaceId: string, batchIds: string[]) {
  const links = new Map<string, { id: string; title: string }[]>();
  if (!batchIds.length) return links;
  const sources = await tx.actionCreationSource.findMany({
    where: { workspaceId, sourceType: "WEB_REQUEST", sourceGroupId: { in: batchIds.map(id => shortagePrefix + id) },
      action: { workspaceId, isPrivate: false, archivedAt: null, duplicateOfActionId: null,
        status: { in: ["OPEN", "IN_PROGRESS"] } } },
    select: { sourceGroupId: true, action: true },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
  });
  if (!sources.length) return links;
  const visible = await readableArtifactIds(actor, workspaceId, "Action", sources.map(s => s.action), tx);
  for (const { sourceGroupId, action } of sources) {
    const batchId = sourceGroupId?.slice(shortagePrefix.length);
    if (!batchId || !visible.has(action.id)) continue;
    // A previous investigation can be reopened while a new one is in progress.
    const existing = links.get(batchId) ?? [];
    if (!existing.some(item => item.id === action.id)) existing.push({ id: action.id, title: action.title });
    links.set(batchId, existing);
  }
  return links;
}

export function recentFollowUps(tx: Tx, actor: AppActor, workspaceId: string, groupId: string) {
  return visibleFollowUps(tx, actor, workspaceId, { groupId });
}

// An older reply can still have open work. Read only the exact versions on
// this desk page, independently of the six most recent tasks for the request.
export function replyFollowUps(tx: Tx, actor: AppActor, workspaceId: string, batchId: string, versions: number[]) {
  return visibleFollowUps(tx, actor, workspaceId, { batchId, versions });
}

async function visibleFollowUps(
  tx: Tx, actor: AppActor, workspaceId: string, scope: { groupId: string } | { batchId: string; versions: number[] },
) {
  const batchId = "batchId" in scope ? scope.batchId :
    scope.groupId.startsWith(batchPrefix) ? scope.groupId.slice(batchPrefix.length) : undefined;
  const replies = "versions" in scope ? { in: scope.versions.map(version => replyPrefix + scope.batchId + ":" + version) }
    : batchId ? { startsWith: replyPrefix + batchId + ":" } : undefined;
  const origin = (sourceGroupId: string | { startsWith: string } | { in: string[] }) => ({
    creationSources: { some: { workspaceId, sourceType: "WEB_REQUEST", sourceGroupId } },
  });
  const criteria: Prisma.ActionWhereInput[] = [];
  if ("groupId" in scope) {
    criteria.push(origin(scope.groupId));
    if (batchId) criteria.push({ ...origin(shortagePrefix + batchId), status: "COMPLETED" });
  }
  if (replies) criteria.push(origin(replies));
  const actions = await tx.action.findMany({
    where: {
      workspaceId, isPrivate: false, archivedAt: null, duplicateOfActionId: null, status: { not: "DRAFT" },
      OR: criteria,
    },
    // A merged task can also belong to other requests. Only read references for this one.
    include: { creationSources: replies ? {
      where: { workspaceId, sourceType: "WEB_REQUEST", sourceGroupId: replies },
      select: { sourceGroupId: true },
    } : false },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: "groupId" in scope ? 6 : undefined,
  });
  if (!actions.length) return [];
  const visible = await readableArtifactIds(actor, workspaceId, "Action", actions, tx);
  return actions.filter(action => visible.has(action.id)).map(({ id, title, status, creationSources }) => {
    const replyVersions = batchId && groupReplies(creationSources).get(batchId);
    return { id, title, completed: status === "COMPLETED", ...(replyVersions && { replyVersions }) };
  });
}
