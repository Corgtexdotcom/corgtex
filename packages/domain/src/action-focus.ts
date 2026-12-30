import { createHash } from "node:crypto";
import type { Action, DeliberationEntry, FocusPlacement, Prisma } from "@prisma/client";
import { getMcpOrigin, getSupportAuthorizationContext, prisma, type AppActor } from "@corgtex/shared";
import { requireTaskSourceRevisions, updateActionChecklistItem } from "./actions";
import { requireWorkspaceOperation } from "./agent-operation-authorization";
import { isGlobalOperator } from "./auth";
import { captureReadableDigestInputs, DigestReadRelease } from "./digest-lineage";
import { invariant } from "./errors";
import { gatherModuleAccessContext } from "./module-access";
import { getModuleManifests, resolveAllModuleAccess } from "./modules";
import { practiceMemberWhere } from "./practices";
import { lineageContentFingerprint, readableArtifactIds } from "./source-lineage";
import { readableWorkItemPage, readWorkItemListSnapshot } from "./work-item-readable-page";
import { acquireWorkItemAdvisoryLock } from "./work-item-versions";

type Tx = Prisma.TransactionClient;
type Placement = FocusPlacement | "NORMAL";
type FocusItem = Pick<Action, "id" | "title" | "version"> & {
  circleName?: string;
  updatedAt: string;
  status: "OPEN" | "IN_PROGRESS";
  due: string | null;
  placement: Placement;
  remindAt: string | null;
};

export async function requireFocusMember(actor: AppActor, workspaceId: string, db: Tx = prisma) {
  invariant(process.env.CORGTEX_MEMBER_HOME === "1", 404, "NOT_FOUND", "Today is unavailable.");
  invariant(actor.kind === "user" && !actor.user.isSupportAccount && !isGlobalOperator(actor) && !getMcpOrigin(),
    403, "FORBIDDEN", "Use a direct member session.");
  const membership = await requireWorkspaceOperation({ actor, workspaceId, operation: "list_actions", tx: db });
  invariant(membership && !getSupportAuthorizationContext()?.origin, 403, "FORBIDDEN", "Direct membership required.");
  const member = await db.member.findFirst({
    where: { ...practiceMemberWhere(workspaceId), id: membership.id, userId: actor.user.id },
    select: { id: true, role: true, practiceEpoch: true, workspace: { select: { slug: true } },
      user: { select: { globalRole: true, displayName: true } } },
  });
  invariant(member && member.user.globalRole !== "OPERATOR" && member.user.displayName !== null,
    403, "FORBIDDEN", "Active human membership required.");
  // Navigation 'read' is the default for all roles. The shared action and
  // discussion writers enforce their own mutation policies independently.
  const context = await gatherModuleAccessContext({ workspaceId, memberId: member.id, role: member.role, db });
  const access = resolveAllModuleAccess(context, getModuleManifests());
  invariant((access.actions ?? "none") !== "none", 403, "FORBIDDEN", "Work is unavailable.");
  return { id: member.id, role: member.role, practiceEpoch: member.practiceEpoch, canWrite: member.workspace.slug !== "jnj-demo",
    canReadCircles: (access.circles ?? "none") !== "none",
    canReadProposals: (access.proposals ?? "none") !== "none" };
}

function assignedWork(workspaceId: string, memberId: string): Prisma.ActionWhereInput {
  return {
    workspaceId, assigneeMemberId: memberId, isPrivate: false, archivedAt: null,
    duplicateOfActionId: null, status: { in: ["OPEN", "IN_PROGRESS"] },
  };
}

export async function readActionFocus(actor: AppActor, workspaceId: string) {
  const { member, items } = await readWorkItemListSnapshot(actor, workspaceId, async release => {
    const db = release.db;
    const member = await requireFocusMember(actor, workspaceId, db);
    const where = assignedWork(workspaceId, member.id);
    const saved = await db.actionFocus.findMany({
      where: { workspaceId, memberId: member.id, memberEpoch: member.practiceEpoch, action: where },
      select: { actionId: true, actionVersion: true, actionUpdatedAt: true, placement: true, remindAt: true },
    });
    const byId = new Map(saved.map(row => [row.actionId, row]));
    const items: FocusItem[] = [];
    const byCircle = new Map<string, FocusItem[]>();
    // Admit the same bounded canonical pages as the Actions list. Retain only
    // the compact authorized cards, never a second inventory of task bodies.
    await readableWorkItemPage<Action>({
      actor, workspaceId, release, kind: "Action", take: 0, skip: 0,
      load: after => db.action.findMany({
        where, take: 100, ...(after && { cursor: { id: after.id }, skip: 1 }),
        orderBy: [{ dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }, { id: "desc" }],
      }),
      includeInResult: ({ id, version, updatedAt, title, status, dueAt, circleId }) => {
        invariant(status === "OPEN" || status === "IN_PROGRESS", 409, "SOURCE_CHANGED", "Work changed.");
        const previous = byId.get(id);
        // Status-only transitions and checklist updates can keep the same
        // content version. Revisit that work even when a task was reopened.
        const current = previous?.actionVersion === version
          && previous.actionUpdatedAt.getTime() === updatedAt.getTime() ? previous : null;
        const item: FocusItem = { id, version, updatedAt: updatedAt.toISOString(), title, status, due: dueAt?.toISOString() ?? null,
          placement: current?.placement ?? "NORMAL", remindAt: current?.remindAt?.toISOString() ?? null };
        items.push(item);
        if (member.canReadCircles && circleId) {
          if (!byCircle.has(circleId)) byCircle.set(circleId, []);
          byCircle.get(circleId)!.push(item);
        }
        return true;
      },
    });
    // Resolve each referenced circle once, under the queue's own release proof.
    const ids = [...byCircle.keys()];
    for (let offset = 0; offset < ids.length; offset += 100) {
      const circles = await db.circle.findMany({
        where: { workspaceId, archivedAt: null, id: { in: ids.slice(offset, offset + 100) } },
      });
      const { records } = await release.capture("Circle", circles);
      for (const circle of records) {
        for (const item of byCircle.get(circle.id)!) item.circleName = circle.name;
      }
    }
    return { member, items };
  }, "Action");

  const latest = await requireFocusMember(actor, workspaceId);
  invariant(latest.id === member.id && latest.practiceEpoch === member.practiceEpoch && latest.canReadCircles === member.canReadCircles,
    409, "SOURCE_CHANGED", "Membership changed.");
  return { now: new Date().toISOString(), canOrganize: latest.canWrite, items };
}

// Use the same lock as updates to the shared action. This result is for
// transaction-local checks only and must never be serialized to a client.
export async function requireFocusedActionForWrite(
  tx: Tx, actor: AppActor, workspaceId: string, actionId: string, expectedVersion: number, expectedUpdatedAt: string,
) {
  await acquireWorkItemAdvisoryLock(tx, "Action", actionId);
  const member = await requireFocusMember(actor, workspaceId, tx);
  invariant(member.canWrite, 403, "DEMO_MODE", "This workspace is read-only.");
  const action = await requireLockedAssignedAction(tx, actor, workspaceId, member, actionId, expectedVersion, expectedUpdatedAt);
  return { member, action };
}

/** Internal to assignment-backed views. The caller holds the work item advisory
 * lock and has authorized this member for its surface in the same transaction. */
export async function requireLockedAssignedAction(
  tx: Tx, actor: AppActor, workspaceId: string, member: { id: string; practiceEpoch: number },
  actionId: string, expectedVersion: number, expectedUpdatedAt: string,
) {
  invariant(actor.kind === "user", 403, "FORBIDDEN", "Use a direct member session.");
  // Checklist writers touch updatedAt without acquiring the version lock.
  // As in action completion, lock the assignment before the membership and
  // validate both while the caller's transaction still holds those rows.
  const assigned = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Action" WHERE id = ${actionId} AND "workspaceId" = ${workspaceId}
    AND "assigneeMemberId" = ${member.id} FOR UPDATE`;
  invariant(assigned.length === 1, 404, "NOT_FOUND", "Action not found.");
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Member" WHERE id = ${member.id}
    AND "workspaceId" = ${workspaceId} AND "practiceEpoch" = ${member.practiceEpoch} AND "userId" = ${actor.user.id} FOR SHARE`;
  invariant(locked.length === 1, 403, "FORBIDDEN", "Membership changed.");
  const action = await tx.action.findFirst({ where: { ...assignedWork(workspaceId, member.id), id: actionId } });
  invariant(action && (await readableArtifactIds(actor, workspaceId, "Action", [action], tx)).has(actionId),
    404, "NOT_FOUND", "Action not found.");
  invariant(action.version === expectedVersion && action.updatedAt.toISOString() === expectedUpdatedAt,
    409, "CONFLICT", "The action changed. Reload to continue.");
  return action;
}

// Use the same order and visibility as listActionChecklistItems inside the
// assignment lock. The ordinary writer still checks checklist permissions.
export async function completeFocusStep(
  tx: Tx, actor: AppActor, workspaceId: string, actionId: string,
  input: {
    checklistItemId: string; expectedVersion: number; expectedUpdatedAt: string;
    expectedBatchRevision?: string; expectedPracticeRevision?: string; expectedProposalRevision?: string;
  },
) {
  const { checklistItemId, expectedVersion, expectedUpdatedAt } = input;
  const { member, action } = await requireFocusedActionForWrite(tx, actor, workspaceId, actionId, expectedVersion, expectedUpdatedAt);
  const pending = await tx.actionChecklistItem.findMany({
    where: { workspaceId, actionId, completedAt: null },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  const { records } = await captureReadableDigestInputs({
    actor, workspaceId, db: tx, kind: "ActionChecklistItem", records: pending, firstReadableOnly: true,
  });
  invariant(records[0]?.id === checklistItemId,
    409, "SOURCE_CHANGED", "The next step changed. Refresh the task.");
  // A receipt or a decision can change without moving the checklist.
  await requireTaskSourceRevisions(tx, actor, action, member, {
    batchRevision: input.expectedBatchRevision,
    practiceRevision: input.expectedPracticeRevision,
    proposalRevision: input.expectedProposalRevision,
  });
  await updateActionChecklistItem(actor, { workspaceId, checklistItemId, completed: true }, tx);
}

// Replies do not advance the task version. Bind a draft to the exact visible
// conversation and member epoch, including when the thread was empty.
type FocusMember = Pick<Awaited<ReturnType<typeof requireFocusMember>>, "id" | "practiceEpoch">;
const discussionSize = 3;
export function focusDiscussion<T extends DeliberationEntry>(member: FocusMember, actionId: string, readable: T[]) {
  const recent = readable.filter(entry => !entry.adviceRequestId && !entry.targetMemberId &&
    !entry.targetCircleId && entry.bodyMd?.trim())
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)).slice(-discussionSize);
  const evidence = recent.map(entry => [entry.id, lineageContentFingerprint("DeliberationEntry", entry)]);
  const revision = createHash("sha256").update(JSON.stringify([member.id, member.practiceEpoch, actionId, evidence])).digest("hex");
  // The conversation can change without ending the member's assignment.
  // Keep that distinction without sending internal membership data to the UI.
  const draftScope = createHash("sha256").update(JSON.stringify([member.id, member.practiceEpoch, actionId])).digest("hex");
  return { recent, revision, draftScope };
}

// Call only after admitting the assigned action. Read newest first and stop
// after three visible replies, continuing past any unreadable entries.
export async function readAssignedDiscussion(
  actor: AppActor, workspaceId: string, member: FocusMember, actionId: string, tx?: Tx,
) {
  const release = tx ? null : new DigestReadRelease(actor, workspaceId);
  const readable: DeliberationEntry[] = [];
  let cursor: string | undefined;
  while (readable.length < discussionSize) {
    const entries: DeliberationEntry[] = await (tx ?? prisma).deliberationEntry.findMany({
      where: { workspaceId, parentType: "ACTION", parentId: actionId, adviceRequestId: null, targetMemberId: null, targetCircleId: null },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: discussionSize,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    if (!entries.length) break;
    const { records } = release ? await release.capture("DeliberationEntry", entries)
      : await captureReadableDigestInputs({ actor, workspaceId, db: tx, kind: "DeliberationEntry", records: entries });
    readable.push(...records.filter(entry => entry.bodyMd?.trim()));
    if (entries.length < discussionSize) break;
    cursor = entries[entries.length - 1].id;
  }
  const result = focusDiscussion(member, actionId, readable);
  return release ? release.finish(result) : result;
}

export async function requireFocusDiscussion(
  tx: Tx, actor: AppActor, workspaceId: string, member: FocusMember, actionId: string, expected: string | undefined,
) {
  const { revision, recent } = await readAssignedDiscussion(actor, workspaceId, member, actionId, tx);
  // Older completion forms sent only the task revision. They can safely
  // finish work only when there is no general discussion to review.
  invariant(expected === undefined ? recent.length === 0 : revision === expected,
    409, "SOURCE_CHANGED", "The discussion changed. Review the latest reply.");
}

export function setActionFocus(actor: AppActor, workspaceId: string, input: {
  actionId: string; expectedVersion: number; expectedUpdatedAt: string; placement: Placement;
  expectedDiscussionRevision?: string;
}) {
  const { actionId, expectedVersion, placement } = input;
  return prisma.$transaction(async tx => {
    const { member, action } = await requireFocusedActionForWrite(tx, actor, workspaceId, actionId, expectedVersion, input.expectedUpdatedAt);
    if (input.expectedDiscussionRevision) {
      await requireFocusDiscussion(tx, actor, workspaceId, member, actionId, input.expectedDiscussionRevision);
    }
    const key = { workspaceId, memberId: member.id, actionId };
    const now = new Date();
    const remindAt = placement === "REMIND" ? new Date(now.getTime() + 48 * 60 * 60 * 1000) : null;
    if (placement === "NORMAL") {
      await tx.actionFocus.deleteMany({ where: key });
    } else {
      const values = { memberEpoch: member.practiceEpoch, actionVersion: action.version, actionUpdatedAt: action.updatedAt,
        placement, remindAt };
      await tx.actionFocus.upsert({
        where: { workspaceId_memberId_actionId: key }, create: { ...key, ...values }, update: values,
      });
    }
    return { actionId, placement, now: now.toISOString(), remindAt: remindAt?.toISOString() ?? null };
  });
}
