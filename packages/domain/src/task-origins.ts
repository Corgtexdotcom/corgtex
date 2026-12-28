import type { Prisma } from "@prisma/client";
import { prisma, type AppActor } from "@corgtex/shared";
import { readableArtifactIds } from "./source-lineage";

type Tx = Prisma.TransactionClient;

// Keep explicit origins on the Action's creation receipts. Merged Actions
// may have several. The caller must admit the task and each source separately.
export const batchPrefix = "world-batch:";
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
  return {
    batches: ids(batchPrefix), practices: ids(practicePrefix),
    reviews: actor.kind === "user" ? ids(reviewPrefix(actor.user.id)) : [],
  };
}

export async function recentFollowUps(tx: Tx, actor: AppActor, workspaceId: string, groupId: string) {
  const actions = await tx.action.findMany({
    where: {
      workspaceId, isPrivate: false, archivedAt: null, duplicateOfActionId: null, status: { not: "DRAFT" },
      creationSources: { some: { workspaceId, sourceType: "WEB_REQUEST", sourceGroupId: groupId } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: 6,
  });
  if (!actions.length) return [];
  const visible = await readableArtifactIds(actor, workspaceId, "Action", actions, tx);
  return actions.flatMap(({ id, title, status }) => visible.has(id)
    ? [{ id, title, completed: status === "COMPLETED" }] : []);
}
