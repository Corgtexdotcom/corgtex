import type { Prisma } from "@prisma/client";
import { prisma, type AppActor } from "@corgtex/shared";
import { readableArtifactIds } from "./source-lineage";

type Tx = Prisma.TransactionClient;

// Keep explicit origins on the Action's creation receipts. Merged Actions
// may have several. The caller must admit the task and each source separately.
export const batchPrefix = "world-batch:";
export const practicePrefix = "practice:";

export async function taskOrigins(workspaceId: string, actionId: string) {
  const rows = await prisma.actionCreationSource.findMany({
    where: { workspaceId, actionId, sourceType: "WEB_REQUEST", sourceGroupId: { not: null } },
    select: { sourceGroupId: true },
  });
  const ids = (prefix: string) => rows.flatMap(({ sourceGroupId }) =>
    sourceGroupId?.startsWith(prefix) ? [sourceGroupId.slice(prefix.length)] : []);
  return { batches: ids(batchPrefix), practices: ids(practicePrefix) };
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
