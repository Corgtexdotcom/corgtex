import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { prisma, type AppActor } from "@corgtex/shared";
import { z } from "zod";
import { completeFocusStep, readAssignedDiscussion } from "./action-focus";
import { readTaskInvitations } from "./advice-requests";
import { getAction, listActionChecklistItems } from "./actions";
import { invariant } from "./errors";
import { completeWorldAction, readWorldDirectory, requireWorldAccess } from "./world-directory";
import { commandWorldInbox, readInboxSignal, readWorldInbox } from "./world-inbox";
import { retryWorldRead } from "./world-read";
import { worldBatchId } from "./world-flow";
import { commandWorldOperations, readWorldOperations } from "./world-operations";
import { commandWorldAgent, readWorldAgents, worldAgentCommand } from "./world-agents";

const id = z.string().trim().min(1).max(191);
const page = z.coerce.number().int().min(1).max(100000).optional();
const query = z.strictObject({
  peerId: id.optional(), before: z.uuid().optional(), flowPage: page, batchPage: page, batchId: worldBatchId.optional(),
  watch: z.uuid().optional(), receiptPage: page, holdPage: page, verifyRequest: z.uuid().optional(),
});
export const worldRequest = z.strictObject({ memberId: id, command: z.looseObject({ kind: id }) });
const taskRevision = z.strictObject({
  actionId: id, expectedVersion: z.int().positive(), expectedUpdatedAt: z.iso.datetime(),
});
const stepCommand = taskRevision.extend({ kind: z.literal("STEP"), checklistItemId: id });
const completion = taskRevision.extend({
  kind: z.literal("COMPLETE"), completedVia: z.string().trim().min(1).max(2000).optional(),
  expectedPracticeRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  expectedProposalRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  expectedBatchRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  expectedDiscussionRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

// Clients compare this value only to discard stale views. The server always
// authorizes each read and command independently.
function accessRevision(workspaceId: string, access: Awaited<ReturnType<typeof requireWorldAccess>>) {
  return createHash("sha256").update(JSON.stringify([workspaceId, access])).digest("hex");
}

// A peer can rejoin with the same ID while the original private thread expires.
// The event must still be live even if it's outside the requested page.
async function requireConversation(workspaceId: string, access: Awaited<ReturnType<typeof requireWorldAccess>>, watch: string) {
  invariant(access.access.members !== "none" && !(await readInboxSignal(workspaceId, access.memberId, watch)).watchExpired,
    404, "NOT_FOUND", "Conversation unavailable.");
}

// The server is the only source of visible IDs. A URL may select a page or
// narrow a thread, but cannot add a member, role or circle to this projection.
export async function readWorld(actor: AppActor, workspaceId: string, options: unknown = {}) {
  const parsed = query.safeParse(options);
  invariant(parsed.success, 400, "INVALID_INPUT", "Invalid world view.");
  const { peerId, before, flowPage, batchPage, batchId, watch, receiptPage, holdPage, verifyRequest } = parsed.data;
  const permissions = await requireWorldAccess(prisma, actor, workspaceId);
  invariant(permissions.access.actions !== "none", 403, "FORBIDDEN", "Actions unavailable.");
  const directory = await readWorldDirectory(actor, workspaceId);
  const circles = directory.circles.map(c => c.id);
  const members = new Set(directory.people.map(p => p.id));
  invariant(!peerId || members.has(peerId), 404, "NOT_FOUND", "Colleague unavailable.");
  const [agents, operations, messages] = await Promise.all([
    readWorldAgents(actor, workspaceId, circles),
    readWorldOperations(actor, workspaceId, circles, { flowPage, batchPage, batchId, receiptPage, holdPage, verifyRequest }),
    members.has(directory.viewer.id) ? readWorldInbox(actor, workspaceId, { peerId, before }) : null,
  ]);
  const access = await requireWorldAccess(prisma, actor, workspaceId);
  invariant(isDeepStrictEqual(permissions, access) && access.memberId === directory.viewer.id, 409, "SOURCE_CHANGED", "Membership changed.");
  if (watch) await requireConversation(workspaceId, access, watch);
  const inbox = {
    items: (messages?.items ?? []).filter(m => members.has(m.senderId) && members.has(m.recipientId)),
    nextBefore: messages?.nextBefore ?? null,
    peerId: peerId ?? null,
  };
  return { ...directory, ...agents, ...operations, inbox, accessRevision: accessRevision(workspaceId, access) };
}

export type WorldSnapshot = Awaited<ReturnType<typeof readWorld>>;

// Release the navigable map before walking all the workspace's member,
// assignment and action proofs. No guessed counts or cached user data.
export async function readWorldMap(
  actor: AppActor, workspaceId: string, selection?: { batchId: string; flowPage: number },
): Promise<WorldSnapshot> {
  const access = await requireWorldAccess(prisma, actor, workspaceId);
  invariant(access.access.actions !== "none", 403, "FORBIDDEN", "Actions unavailable.");
  const directory = await readWorldDirectory(actor, workspaceId, "circles");
  const operations = await readWorldOperations(actor, workspaceId, directory.circles.map(c => c.id),
    selection && { ...selection, locateBatch: true });
  invariant(!selection || operations.selectedBatch, 404, "NOT_FOUND", "Delivery unavailable.");
  invariant(directory.viewer.id === access.memberId && isDeepStrictEqual(access, await requireWorldAccess(prisma, actor, workspaceId)),
    409, "SOURCE_CHANGED", "Membership changed.");
  return {
    ...directory, ...operations, agents: [], canManageAgents: false, accessRevision: accessRevision(workspaceId, access),
    inbox: { items: [], nextBefore: null, peerId: null },
  };
}

const updateQuery = query.extend({
  part: z.enum(["agents", "operations", "inbox"]),
  locateBatch: z.literal("1").optional(),
  acceptance: z.uuid().optional(),
  flowId: z.uuid().optional(), stage: z.coerce.number().int().min(0).max(7).optional(),
});

// Polling a run or moving a shipment must not scan every member and task.
// Re-admit only references used by this update. Scope comes from the server.
export async function readWorldUpdate(actor: AppActor, workspaceId: string, options: unknown) {
  const parsed = updateQuery.safeParse(options);
  invariant(parsed.success, 400, "INVALID_INPUT", "Invalid world update.");
  const { part, before, peerId, flowPage, batchPage, batchId, flowId, stage, watch, receiptPage, holdPage, acceptance,
    verifyRequest, locateBatch } = parsed.data;
  invariant(!locateBatch || (part === "operations" && batchId), 400, "INVALID_INPUT", "Select a delivery.");
  const access = await requireWorldAccess(prisma, actor, workspaceId);
  invariant(access.access.actions !== "none", 403, "FORBIDDEN", "Actions unavailable.");
  // A receipt identifies an event, never an entitlement or a client-selected
  // task. Keep the single verified assignment outside the full actions list.
  let assignment: WorldSnapshot["actions"][number] | undefined;
  async function update(): Promise<Partial<WorldSnapshot>> {
    if (part === "inbox") {
      const { items, nextBefore } = await readWorldInbox(actor, workspaceId, { peerId, before });
      const participants = [...new Set([access.memberId, ...(peerId ? [peerId] : []),
        ...items.flatMap(m => [m.senderId, m.recipientId])])];
      const receipt = items.find(m => m.id === acceptance && m.kind === "ACCEPT" && m.senderId === access.memberId);
      const directory = await readWorldDirectory(actor, workspaceId, { participants, actionId: receipt?.actionId ?? undefined });
      const members = new Set(directory.people.map(p => p.id));
      invariant(!peerId || members.has(peerId), 404, "NOT_FOUND", "Colleague unavailable.");
      const visible = items.filter(m => members.has(m.senderId) && members.has(m.recipientId));
      if (receipt && visible.includes(receipt)) {
        assignment = directory.actions.find(a => a.id === receipt.actionId && a.updatedAt === receipt.actionUpdatedAt && a.canComplete);
      }
      return { inbox: { items: visible, nextBefore, peerId: peerId ?? null } };
    }
    const directory = await readWorldDirectory(actor, workspaceId, "circles");
    const circles = directory.circles.map(c => c.id);
    return part === "agents" ? readWorldAgents(actor, workspaceId, circles)
      : readWorldOperations(actor, workspaceId, circles, {
        flowPage, batchPage, batchId, receiptPage, holdPage, verifyRequest, locateBatch: locateBatch === "1",
      });
  }
  const changes = await update();
  // Only a visible route can select a roster. Follow the lot if it changed stages.
  const batch = changes.selectedBatch;
  const flow = changes.flows?.find(f => f.id === (batchId ? batch?.flowId : flowId));
  const index = batchId ? batch?.stage : stage;
  const current = index === undefined ? undefined : flow?.stages[index];
  let owners;
  if (current?.circleId) {
    const { circleId, roleId } = current;
    const { roles } = await readWorldDirectory(actor, workspaceId, { circleId, roleId });
    const roleName = roles.find(role => role.id === roleId)?.name;
    owners = { circleId, roleId, ...(roleName && { roleName }), memberIds: [...new Set(roles.flatMap(role => role.memberIds))] };
  }
  invariant(isDeepStrictEqual(access, await requireWorldAccess(prisma, actor, workspaceId)),
    409, "SOURCE_CHANGED", "Access changed. Refresh this workspace.");
  if (part === "inbox" && watch) await requireConversation(workspaceId, access, watch);
  return { memberId: access.memberId, workspaceId, accessRevision: accessRevision(workspaceId, access), changes, owners, assignment };
}

export async function commandWorld(actor: AppActor, workspaceId: string, body: unknown) {
  const parsed = worldRequest.safeParse(body);
  invariant(parsed.success, 400, "INVALID_INPUT", "Invalid world request.");
  const { memberId, command } = parsed.data;
  const access = await requireWorldAccess(prisma, actor, workspaceId);
  invariant(access.access.actions !== "none", 403, "FORBIDDEN", "Actions unavailable.");
  invariant(access.memberId === memberId, 409, "SOURCE_CHANGED", "Sign-in changed. Reload the workspace.");
  switch (command.kind) {
    case "STEP": {
      const step = stepCommand.safeParse(command);
      invariant(step.success, 400, "INVALID_INPUT", "Select the current step.");
      await prisma.$transaction(tx => completeFocusStep(tx, actor, workspaceId, step.data.actionId, step.data));
      return { id: step.data.actionId };
    }
    case "COMPLETE": {
      const input = completion.safeParse(command);
      invariant(input.success, 400, "INVALID_INPUT", "Select a current task and describe the result in up to 2,000 characters.");
      return completeWorldAction(actor, workspaceId, input.data);
    }
    case "AGENT_REPLY":
    case "AGENT_ASK": {
      const input = worldAgentCommand.safeParse(command);
      invariant(input.success, 400, "INVALID_INPUT", "Invalid agent request.");
      return commandWorldAgent(actor, workspaceId, input.data);
    }
    case "OFFER":
    case "CHAT":
    case "ACCEPT":
    case "DECLINE":
    case "WITHDRAW":
      return commandWorldInbox(actor, workspaceId, command);
    default:
      return commandWorldOperations(actor, workspaceId, command);
  }
}

// Inactive tabs should not rebuild an entire organization's directory to find
// out if a colleague has replied. No titles, message content or peer IDs here.
export function worldInboxSignal(
  actor: AppActor, workspaceId: string, watch?: string, selectedRole?: { circleId?: string; roleId?: string },
) {
  return retryWorldRead(async () => {
    const viewer = await requireWorldAccess(prisma, actor, workspaceId);
    const { memberId, access } = viewer;
    invariant(access.actions !== "none", 403, "FORBIDDEN", "Actions unavailable.");
    const signal = access.members === "none" ? { event: null, chat: false, watchExpired: false }
      : await readInboxSignal(workspaceId, memberId, watch);
    let roleRevision: string | null | undefined;
    if (selectedRole) {
      const scope = z.strictObject({ circleId: id, roleId: id }).safeParse(selectedRole);
      invariant(scope.success, 400, "INVALID_INPUT", "Invalid role selection.");
      const directory = await readWorldDirectory(actor, workspaceId, scope.data);
      // Missing, inaccessible and mismatched selections are indistinguishable.
      roleRevision = directory.roles[0]?.revision ?? null;
    }
    return { memberId, workspaceId, accessRevision: accessRevision(workspaceId, viewer), ...signal, roleRevision };
  });
}

// Details stay out of the organization-wide snapshot. Recheck the action
// revision after admitting checklist rows, just as the Focus card does.
export async function readWorldTask(actor: AppActor, workspaceId: string, actionId: string) {
  invariant(id.safeParse(actionId).success, 400, "INVALID_INPUT", "Invalid task.");
  const viewer = await requireWorldAccess(prisma, actor, workspaceId);
  invariant(viewer.access.actions !== "none", 403, "FORBIDDEN", "Actions unavailable.");
  async function active(detail = false) {
    const record = await getAction(actor, {
      workspaceId, actionId, includeTaskProposal: detail && viewer.canReadProposals, includeTaskAgreement: detail, includeTaskSources: detail,
    });
    invariant(!record.isPrivate && !record.archivedAt && !record.duplicateOfActionId &&
      (record.status === "OPEN" || record.status === "IN_PROGRESS"), 404, "NOT_FOUND", "Task unavailable.");
    return record;
  }
  const before = await active();
  const assigned = before.assigneeMemberId === viewer.memberId && viewer.access.members !== "none";
  const [items, thread, invitations] = await Promise.all([
    listActionChecklistItems(actor, { workspaceId, actionId }),
    assigned
      ? readAssignedDiscussion(actor, workspaceId, { id: viewer.memberId, practiceEpoch: viewer.practiceEpoch }, actionId)
      : null,
    assigned ? readTaskInvitations(actor, workspaceId, actionId) : null,
  ]);
  const current = await active(true);
  const access = await requireWorldAccess(prisma, actor, workspaceId);
  invariant(current.version === before.version && current.updatedAt.getTime() === before.updatedAt.getTime() &&
    current.assigneeMemberId === before.assigneeMemberId && isDeepStrictEqual(viewer, access),
  409, "SOURCE_CHANGED", "Refresh this task.");
  const pending = items.find(item => !item.completedAt);
  return {
    memberId: viewer.memberId, workspaceId, accessRevision: accessRevision(workspaceId, viewer),
    id: actionId, version: current.version, updatedAt: current.updatedAt.toISOString(),
    proposal: current.taskProposal ?? null,
    agreement: current.taskAgreement ?? null,
    batches: current.taskBatches, batchRevision: current.taskBatchRevision,
    practices: current.taskPractices, practiceRevision: current.taskPracticeRevision,
    reviews: current.taskReviews,
    hasPrivateNote: current.hasPrivateNote,
    invitations,
    discussionRevision: thread?.revision ?? null,
    discussion: thread?.recent.map(entry => ({
      id: entry.id, body: entry.bodyMd, mine: entry.authorUserId === viewer.userId, resolved: !!entry.resolvedAt,
    })) ?? [],
    body: current.bodyMd, total: items.length, done: items.filter(i => i.completedAt).length,
    next: pending ? { id: pending.id, title: pending.title } : null,
    stepsEnabled: process.env.CORGTEX_MEMBER_HOME === "1" && current.assigneeMemberId === viewer.memberId,
  };
}
export type WorldTask = Awaited<ReturnType<typeof readWorldTask>>;
