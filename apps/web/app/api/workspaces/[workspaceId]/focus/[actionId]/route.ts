import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AppError, completeFocusStep, focusDiscussion, getAction, isFocusSuggestionAvailable, listActionChecklistItems,
  listDeliberationEntries, postDeliberationEntry, readTaskInvitations, requireFocusDiscussion, requireFocusMember, requireFocusedActionForWrite,
  requireTaskSourceRevisions, reviewedTaskSources, updateAction,
} from "@corgtex/domain";
import { prisma } from "@corgtex/shared";
import { validateBody } from "@/lib/http";
import { withWorkspaceRoute } from "@/lib/route-handler";
import { focusSourceFields, requireLocalJson } from "../input";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };

export const GET = withWorkspaceRoute(async (_req, { actor, workspaceId, params: { actionId } }) => {
  const member = await requireFocusMember(actor, workspaceId);
  const task = await getAction(actor, { workspaceId, actionId });
  if (task.isPrivate || task.archivedAt || task.duplicateOfActionId
    || task.assigneeMemberId !== member.id || !task.assigneeMember?.isActive
    || (task.status !== "OPEN" && task.status !== "IN_PROGRESS")) {
    throw new AppError(404, "NOT_FOUND", "Task unavailable.");
  }
  const [items, entries, suggest, invitations] = await Promise.all([
    listActionChecklistItems(actor, { workspaceId, actionId }),
    listDeliberationEntries(actor, { workspaceId, parentType: "ACTION", parentId: actionId }),
    member.canWrite && isFocusSuggestionAvailable(workspaceId),
    member.canWrite ? readTaskInvitations(actor, workspaceId, actionId) : null,
  ]);
  // The assignment or access to the parent could change during the child reads.
  const current = await getAction(actor, {
    workspaceId, actionId, includeTaskProposal: member.canReadProposals, includeTaskAgreement: true, includeTaskSources: true,
  });
  const latest = await requireFocusMember(actor, workspaceId);
  if (current.version !== task.version || current.updatedAt.getTime() !== task.updatedAt.getTime()
    || current.status !== task.status || current.isPrivate || current.duplicateOfActionId
    || current.assigneeMemberId !== member.id || !current.assigneeMember?.isActive
    || latest.id !== member.id || latest.practiceEpoch !== member.practiceEpoch) {
    throw new AppError(409, "SOURCE_CHANGED", "The task changed. Refresh the queue.");
  }
  // Only general discussion affects completion. Never mix private replies
  // into this preview or fall back to email for a name.
  const { recent, revision: discussionRevision, draftScope } = focusDiscussion(latest, actionId, entries);
  // Do not prepare instructions from a confirmation that predates a client
  // correction. The discussion itself remains available to the assignee.
  const latestBrief = Math.max(current.updatedAt.getTime(), ...(current.taskBatches ?? []).map(({ service }) =>
    service?.clientReplyAt ? Date.parse(service.clientReplyAt) : 0));
  const discussion = recent.map(entry => {
    const name = entry.author?.displayName?.trim();
    return { id: entry.id, author: name && !name.includes("@") ? name : null, body: entry.bodyMd,
      mine: actor.kind === "user" && entry.authorUserId === actor.user.id, kind: entry.entryType, resolved: !!entry.resolvedAt,
      sinceEdit: entry.createdAt.getTime() >= latestBrief };
  });
  const next = items.find(item => !item.completedAt);
  return NextResponse.json({
    id: current.id, version: current.version, updatedAt: current.updatedAt.toISOString(),
    proposal: latest.canReadProposals ? current.taskProposal ?? null : null,
    agreement: current.taskAgreement ?? null,
    batches: current.taskBatches, batchRevision: current.taskBatchRevision,
    practices: current.taskPractices, practiceRevision: current.taskPracticeRevision,
    reviews: current.taskReviews,
    hasPrivateNote: current.hasPrivateNote,
    invitations: latest.canWrite ? invitations : null,
    body: current.bodyMd, canEdit: latest.canWrite, canDiscuss: latest.canWrite, draftScope,
    canSuggest: latest.canWrite && suggest && latestBrief === current.updatedAt.getTime(),
    checklist: { done: items.filter(item => item.completedAt).length, total: items.length,
      next: next?.title ?? null, nextId: next?.id ?? null }, discussion, discussionRevision,
  }, { headers });
});

// Content versions do not increment when only the lifecycle state changes.
const revision = { expectedVersion: z.int().positive(), expectedUpdatedAt: z.iso.datetime() };
const thread = z.string().regex(/^[a-f0-9]{64}$/);
const changes = z.union([
  z.strictObject({ ...revision, ...focusSourceFields, appendNote: z.string().trim().min(1).max(2000), expectedDiscussionRevision: thread }),
  z.strictObject({ ...revision, ...focusSourceFields, checklistItemId: z.string().trim().min(1) }),
  z.strictObject({ ...revision, status: z.literal("IN_PROGRESS") }),
  z.strictObject({ ...revision, ...focusSourceFields, status: z.literal("COMPLETED"), completedVia: z.string().trim().min(1).max(2000),
    expectedDiscussionRevision: thread.optional() }),
  z.strictObject({
    ...revision,
    title: z.string().trim().min(1).optional(),
    bodyMd: z.string().nullable().optional(),
    dueAt: z.iso.datetime().nullable().optional(),
  }).refine(input => input.title !== undefined || input.bodyMd !== undefined || input.dueAt !== undefined),
]);

export const PATCH = withWorkspaceRoute(async (req, { actor, workspaceId, params: { actionId } }) => {
  requireLocalJson(req);
  const { expectedUpdatedAt, ...input } = await validateBody(req, changes);
  await prisma.$transaction(async tx => {
    if ("checklistItemId" in input) {
      return completeFocusStep(tx, actor, workspaceId, actionId, { ...input, expectedUpdatedAt });
    }
    const { member, action } = await requireFocusedActionForWrite(tx, actor, workspaceId, actionId, input.expectedVersion, expectedUpdatedAt);
    if ("appendNote" in input) {
      await requireFocusDiscussion(tx, actor, workspaceId, member, actionId, input.expectedDiscussionRevision);
      await requireTaskSourceRevisions(tx, actor, action, member, reviewedTaskSources(input));
      const bodyMd = [action.bodyMd, input.appendNote].filter(Boolean).join("\n\n");
      await updateAction(actor, { workspaceId, actionId, expectedVersion: input.expectedVersion, bodyMd, _tx: tx });
      return;
    }
    if ("status" in input && input.status === "COMPLETED") {
      await requireFocusDiscussion(tx, actor, workspaceId, member, actionId, input.expectedDiscussionRevision);
      await updateAction(actor, { workspaceId, actionId, _tx: tx, expectedVersion: input.expectedVersion,
        status: input.status, completedVia: input.completedVia,
        completionReview: { updatedAt: expectedUpdatedAt, ...reviewedTaskSources(input) } });
      return;
    }
    const data = "status" in input ? input : {
      ...input, dueAt: input.dueAt == null ? input.dueAt : new Date(input.dueAt),
    };
    await updateAction(actor, { ...data, workspaceId, actionId, _tx: tx });
  });
  return NextResponse.json({ ok: true }, { headers });
});

const reply = z.strictObject({
  ...revision, ...focusSourceFields, kind: z.enum(["question", "call", "comment"]), body: z.string().trim().min(1).max(2000),
  expectedDiscussionRevision: thread.optional(),
});

export const POST = withWorkspaceRoute(async (req, { actor, workspaceId, params: { actionId } }) => {
  requireLocalJson(req);
  const input = await validateBody(req, reply);
  await prisma.$transaction(async tx => {
    const { member, action } = await requireFocusedActionForWrite(tx, actor, workspaceId, actionId, input.expectedVersion, input.expectedUpdatedAt);
    if (input.expectedDiscussionRevision) {
      await requireFocusDiscussion(tx, actor, workspaceId, member, actionId, input.expectedDiscussionRevision);
    }
    await requireTaskSourceRevisions(tx, actor, action, member, reviewedTaskSources(input));
    // Suggested wording is editable. A question or call suggestion is an
    // ordinary task reply, with the same visibility and notifications.
    await postDeliberationEntry(actor, {
      workspaceId, parentType: "ACTION", parentId: actionId, entryType: "REACTION", bodyMd: input.body,
    }, tx);
  });
  return NextResponse.json({ ok: true }, { status: 201, headers });
});
