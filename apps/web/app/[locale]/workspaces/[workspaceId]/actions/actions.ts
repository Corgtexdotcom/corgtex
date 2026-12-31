"use server";

import { enforceDemoGuard } from "@/lib/demo-guard";
import { requirePageActor } from "@/lib/auth";
import { asString, asOptional, asOptionalInt, duplicateGuardFromFormData, refresh } from "../action-utils";
import {
  AppError,
  actionRequestSource,
  getAction,
  requireWorkspaceMembership,
  resolveWorkspaceModuleAccess,
  createAction,
  createActionChecklistItem,
  createAdviceRequest,
  deleteAction,
  deleteActionChecklistItem,
  updateAction,
  updateActionChecklistItem,
  publishAction,
  returnActionToDraft,
  postDeliberationEntry,
  resolveDeliberationEntry,
  updateDeliberationEntry,
  upsertWorkspaceExternalResourceFromUrl
} from "@corgtex/domain";
import type { AdviceRequestAudienceType, AdviceRequestPreferredChannel, Prisma } from "@prisma/client";
import type { WorkItemEditActionState } from "@/lib/components/WorkItemEditForm";
import { uploadWorkItemEvidenceDocument } from "../work-item-evidence-upload";
import { redirect } from "next/navigation";
import { getLocale } from "next-intl/server";
import { appendActionReturnTo, buildActionListReturnHref } from "./return-context";
import { buildActionListQuery } from "./view-model";

function asStringArray(formData: FormData, key: string) {
  return formData.getAll(key).map((value) => String(value).trim()).filter(Boolean);
}

function asOptionalDate(formData: FormData, key: string) {
  const value = asOptional(formData, key);
  return value ? new Date(value) : null;
}

const ACTION_CONTENT_FIELDS = [
  "title",
  "bodyMd",
  "priority",
  "circleId",
  "assigneeMemberId",
  "dueAt",
  "proposalId",
] as const;

function actionContentExpectedVersion(formData: FormData) {
  return ACTION_CONTENT_FIELDS.some((field) => formData.has(field))
    ? expectedVersionFromForm(formData)
    : undefined;
}

function expectedVersionFromForm(formData: FormData) {
  const value = asString(formData, "expectedVersion");
  if (!/^[1-9]\d*$/.test(value)) {
    throw new AppError(400, "INVALID_INPUT", "Expected version must be a positive integer.");
  }
  const expectedVersion = Number(value);
  if (!Number.isSafeInteger(expectedVersion)) {
    throw new AppError(400, "INVALID_INPUT", "Expected version must be a positive integer.");
  }
  return expectedVersion;
}

export async function createActionAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  const locale = await getLocale();
  const saved = await createAction(actor, {
    workspaceId,
    title: asString(formData, "title"),
    bodyMd: asOptional(formData, "bodyMd"),
    proposalId: asOptional(formData, "proposalId"),
    assigneeMemberId: asOptional(formData, "assigneeMemberId"),
    dueAt: formData.has("dueAt") ? asOptionalDate(formData, "dueAt") : undefined,
    priority: asOptionalInt(formData, "priority"),
    isPrivate: formData.has("isPrivate") ? formData.get("isPrivate") === "on" : true,
    duplicateGuard: duplicateGuardFromFormData(formData),
    source: actionRequestSource("WEB_REQUEST", actor.kind === "user" ? actor.user.id : actor.label, asString(formData, "idempotencyKey")),
  });
  refresh(workspaceId);
  const returnTo = buildActionListReturnHref(
    workspaceId,
    buildActionListQuery({ status: saved.status }, "workspace"),
  );
  redirect(appendActionReturnTo(
    `/${locale}/workspaces/${encodeURIComponent(workspaceId)}/actions/${encodeURIComponent(saved.id)}`,
    returnTo,
  ));
}

export async function updateActionAction(formData: FormData) {
  const expectedVersion = actionContentExpectedVersion(formData);
  const status = asOptional(formData, "status") as "DRAFT" | "OPEN" | "IN_PROGRESS" | "COMPLETED" | null;
  if (status === "COMPLETED" || formData.has("completedVia")) {
    throw new AppError(400, "INVALID_INPUT", "Use the Action completion dialog to record a result.");
  }
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  const actionId = asString(formData, "actionId");
  try {
    await updateAction(actor, {
      workspaceId,
      actionId,
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      title: asOptional(formData, "title") ?? undefined,
      bodyMd: formData.has("bodyMd") ? asOptional(formData, "bodyMd") : undefined,
      assigneeMemberId: formData.has("assigneeMemberId") ? asOptional(formData, "assigneeMemberId") : undefined,
      dueAt: formData.has("dueAt") ? asOptionalDate(formData, "dueAt") : undefined,
      priority: formData.has("priority") ? (asOptionalInt(formData, "priority") ?? 0) : undefined,
      status: status ?? undefined,
    });
  } catch (error) {
    if (expectedVersion !== undefined && error instanceof AppError && error.code === "VERSION_CONFLICT") {
      redirect(`/workspaces/${workspaceId}/actions?versionConflict=${encodeURIComponent(actionId)}`);
    }
    throw error;
  }
  refresh(workspaceId);
}

// Read only the selected Action when its dialog opens, including on the board.
// This is collaborative work. Focus and World have separate assignment rules.
export async function actionCompletionAction(workspaceId: string, actionId: string, formData?: FormData) {
  try {
    const actor = await requirePageActor();
    async function read() {
      const action = await getAction(actor, { workspaceId, actionId, includeTaskProposal: true, includeTaskSources: true });
      if (action.duplicateOfActionId) return { state: "unavailable" } as const;
      if (action.status === "COMPLETED") return { state: "closed" } as const;
      const member = action.taskProposal && await requireWorkspaceMembership({ actor, workspaceId });
      const access = member && await resolveWorkspaceModuleAccess({ workspaceId, memberId: member.id, role: member.role });
      const proposal = (access?.proposals ?? "none") === "none" ? null : action.taskProposal ?? null;
      const { title, version, taskBatches: batches, taskBatchRevision: batchRevision } = action;
      const { taskPractices: practices, taskPracticeRevision: practiceRevision } = action;
      const updatedAt = action.updatedAt.toISOString();
      const stamp = JSON.stringify([version, updatedAt, action.status, batchRevision, proposal?.revision, practiceRevision]);
      return { state: "open", title, version, updatedAt, batches, batchRevision, proposal, practices, practiceRevision, stamp } as const;
    }
    if (formData) await enforceDemoGuard(workspaceId);
    // Reject obsolete drafts before ingesting evidence. The domain checks the
    // same sources again under lock, including changes during an upload.
    const current = await read();
    if (!formData || current.state !== "open" || current.stamp !== formData.get("stamp")) return current;
    const completedVia = asOptional(formData, "completedVia");
    if (!completedVia) throw new AppError(400, "INVALID_INPUT", "A result is required.");
    const save = async (tx?: Prisma.TransactionClient, insertEvidence?: () => Promise<string>) => {
      await updateAction(actor, {
        workspaceId, actionId, status: "COMPLETED", completedVia, _tx: tx,
        expectedVersion: current.version,
        completionReview: {
          updatedAt: current.updatedAt, batchRevision: current.batchRevision, proposalRevision: current.proposal?.revision,
          practiceRevision: current.practiceRevision, insertEvidence,
        },
      });
    };
    try {
      const documents = await uploadWorkItemEvidenceDocument(actor, {
        workspaceId, formData, entityType: "Action", entityId: actionId, purpose: "completion_evidence", attach: save,
      });
      if (!documents.length) await save();
    } catch (error) {
      if (error instanceof AppError && error.status === 409 && ["VERSION_CONFLICT", "SOURCE_CHANGED"].includes(error.code)) return await read();
      throw error;
    }
    refresh(workspaceId);
    return { state: "saved" } as const;
  } catch (error) {
    if (error instanceof AppError && ["STORAGE_LIMIT_EXCEEDED", "TRIAL_STORAGE_LIMIT_EXCEEDED"].includes(error.code)) {
      return { state: "storage" } as const;
    }
    if (error instanceof AppError && [403, 404].includes(error.status)) return { state: "unavailable" } as const;
    throw error;
  }
}

export async function editActionAction(
  _state: WorkItemEditActionState,
  formData: FormData,
): Promise<WorkItemEditActionState> {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  const expectedVersion = expectedVersionFromForm(formData);
  try {
    const updated = await updateAction(actor, {
      workspaceId,
      actionId: asString(formData, "actionId"),
      expectedVersion,
      title: asOptional(formData, "title") ?? undefined,
      bodyMd: formData.has("bodyMd") ? asOptional(formData, "bodyMd") : undefined,
      assigneeMemberId: formData.has("assigneeMemberId") ? asOptional(formData, "assigneeMemberId") : undefined,
      dueAt: formData.has("dueAt") ? asOptionalDate(formData, "dueAt") : undefined,
      priority: formData.has("priority") ? (asOptionalInt(formData, "priority") ?? 0) : undefined,
    });
    refresh(workspaceId);
    return { status: "success", version: updated.version };
  } catch (error) {
    if (error instanceof AppError && error.code === "VERSION_CONFLICT") {
      return { status: "conflict" };
    }
    console.error("Action edit failed", error);
    return { status: "error" };
  }
}

export async function attachActionExternalResourceAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await upsertWorkspaceExternalResourceFromUrl(actor, {
    workspaceId,
    url: asString(formData, "url"),
    descriptionMd: asOptional(formData, "descriptionMd"),
    entityType: "Action",
    entityId: asString(formData, "actionId"),
    purpose: "reference",
  });
  refresh(workspaceId);
}

export async function deleteActionAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await deleteAction(actor, {
    workspaceId,
    actionId: asString(formData, "actionId"),
  });
  refresh(workspaceId);
}

export async function publishActionAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await publishAction(actor, {
    workspaceId,
    actionId: asString(formData, "actionId"),
  });
  refresh(workspaceId);
}

export async function requestActionInputAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  const audienceType = asString(formData, "audienceType") as AdviceRequestAudienceType;

  await createAdviceRequest(actor, {
    workspaceId,
    subjectType: "ACTION",
    subjectId: asString(formData, "actionId"),
    audienceType,
    memberIds: audienceType === "MEMBERS" ? asStringArray(formData, "memberIds") : [],
    targetCircleId: audienceType === "CIRCLE" ? asOptional(formData, "targetCircleId") : null,
    messageMd: asString(formData, "messageMd"),
    deadlineAt: asOptionalDate(formData, "deadlineAt"),
    reminderAt: asOptionalDate(formData, "reminderAt"),
    preferredChannel: asOptional(formData, "preferredChannel") as AdviceRequestPreferredChannel | null,
  });
  refresh(workspaceId);
}

export async function returnActionToDraftAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await returnActionToDraft(actor, {
    workspaceId,
    actionId: asString(formData, "actionId"),
  });
  refresh(workspaceId);
}

export async function postActionDeliberationAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  const adviceRequestId = asOptional(formData, "adviceRequestId") ?? undefined;
  if (!adviceRequestId && (formData.has("adviceRequestId") || formData.has("memberId") || formData.has("expectedVersion"))) {
    return "check" as const;
  }
  try {
    await postDeliberationEntry(actor, {
      workspaceId,
      parentType: "ACTION",
      parentId: asString(formData, "parentId"),
      entryType: asString(formData, "entryType"),
      bodyMd: asString(formData, "bodyMd"),
      targetMemberId: asOptional(formData, "targetMemberId") || undefined,
      targetCircleId: asOptional(formData, "targetCircleId") || undefined,
      adviceRequestId,
      ...(adviceRequestId && { actionReview: {
        memberId: asString(formData, "memberId"),
        expectedVersion: expectedVersionFromForm(formData),
        expectedUpdatedAt: asString(formData, "expectedUpdatedAt"),
        expectedBatchRevision: asOptional(formData, "expectedBatchRevision") ?? undefined,
        expectedPracticeRevision: asOptional(formData, "expectedPracticeRevision") ?? undefined,
        expectedProposalRevision: asOptional(formData, "expectedProposalRevision") ?? undefined,
      } }),
    });
  } catch (error) {
    if (!adviceRequestId || !(error instanceof AppError) || ![400, 403, 404, 409].includes(error.status)) throw error;
    // Re-render the selected invitation. An answered or revoked request no
    // longer has a composer. A changed decision keeps the unsent reply.
    refresh(workspaceId);
    return error.code === "SOURCE_CHANGED" ? "changed" as const : "check" as const;
  }
  refresh(workspaceId);
}

export async function resolveActionDeliberationAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await resolveDeliberationEntry(actor, {
    workspaceId,
    entryId: asString(formData, "entryId"),
    resolvedNote: asString(formData, "resolvedNote"),
  });
  refresh(workspaceId);
}

export async function updateActionDeliberationAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await updateDeliberationEntry(actor, {
    workspaceId,
    entryId: asString(formData, "entryId"),
    entryType: asString(formData, "entryType"),
    bodyMd: asString(formData, "bodyMd"),
  });
  refresh(workspaceId);
}

export async function createActionChecklistItemAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await createActionChecklistItem(actor, {
    workspaceId,
    actionId: asString(formData, "actionId"),
    title: asString(formData, "title"),
  });
  refresh(workspaceId);
}

export async function updateActionChecklistItemAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await updateActionChecklistItem(actor, {
    workspaceId,
    checklistItemId: asString(formData, "checklistItemId"),
    title: formData.has("title") ? asString(formData, "title") : undefined,
    completed: formData.has("completed") ? asString(formData, "completed") === "true" : undefined,
  });
  refresh(workspaceId);
}

export async function deleteActionChecklistItemAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await deleteActionChecklistItem(actor, {
    workspaceId,
    checklistItemId: asString(formData, "checklistItemId"),
  });
  refresh(workspaceId);
}
