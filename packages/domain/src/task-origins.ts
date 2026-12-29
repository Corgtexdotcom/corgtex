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

export async function taskOrigins(workspaceId: string, actionId: string, actor: AppActor, db: Tx = prisma) {
  const rows = await db.actionCreationSource.findMany({
    where: { workspaceId, actionId, sourceType: "WEB_REQUEST", sourceGroupId: { not: null } },
    select: { sourceGroupId: true },
  });
  const ids = (prefix: string) => rows.flatMap(({ sourceGroupId }) =>
    sourceGroupId?.startsWith(prefix) ? [sourceGroupId.slice(prefix.length)] : []);
  // A merged task may refer to different replies on the same request.
  const versions = new Map<string, Set<number>>();
  for (const value of ids(replyPrefix)) {
    const [batchId, version] = value.split(":");
    if (!Number.isSafeInteger(Number(version)) || Number(version) < 1) continue;
    const group = versions.get(batchId) ?? new Set<number>();
    group.add(Number(version));
    versions.set(batchId, group);
  }
  const replyVersions = new Map([...versions].map(([id, group]) => [id, [...group].sort((a, b) => b - a)]));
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

export async function recentFollowUps(tx: Tx, actor: AppActor, workspaceId: string, groupId: string) {
  const origin = (sourceGroupId: string | { startsWith: string }) => ({
    creationSources: { some: { workspaceId, sourceType: "WEB_REQUEST", sourceGroupId } },
  });
  const actions = await tx.action.findMany({
    where: {
      workspaceId, isPrivate: false, archivedAt: null, duplicateOfActionId: null, status: { not: "DRAFT" },
      OR: groupId.startsWith(batchPrefix) ? [origin(groupId),
        origin({ startsWith: replyPrefix + groupId.slice(batchPrefix.length) + ":" }),
        { ...origin(shortagePrefix + groupId.slice(batchPrefix.length)), status: "COMPLETED" },
      ] : [origin(groupId)],
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 6,
  });
  if (!actions.length) return [];
  const visible = await readableArtifactIds(actor, workspaceId, "Action", actions, tx);
  return actions.flatMap(({ id, title, status }) => visible.has(id)
    ? [{ id, title, completed: status === "COMPLETED" }] : []);
}
