"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { enforceDemoGuard } from "@/lib/demo-guard";
import { requirePageActor } from "@/lib/auth";
import { asString, asOptional, asOptionalInt, duplicateGuardFromFormData, refresh } from "../action-utils";
import {
  AppError,
  archiveProposal,
  createProposal,
  createProposalFromTension,
  createAdviceRequest,
  createObjection,
  getProposal,
  recordApprovalDecision,
  reopenProposal,
  resolveProposal,
  resolveObjection,
  returnProposalToDraft,
  submitProposal,
  updateProposal,
  postDeliberationEntry,
} from "@corgtex/domain";
import type { AdviceRequestAudienceType, AdviceRequestPreferredChannel } from "@prisma/client";
import type { WorkItemEditActionState } from "@/lib/components/WorkItemEditForm";
import { uploadWorkItemEvidenceDocument } from "../work-item-evidence-upload";

function asStringArray(formData: FormData, key: string) {
  return formData.getAll(key).map((value) => String(value).trim()).filter(Boolean);
}

function asOptionalDate(formData: FormData, key: string) {
  const value = asOptional(formData, key);
  return value ? new Date(value) : null;
}

function ownerMemberIdFromForm(formData: FormData) {
  return formData.has("ownerMemberId") ? asOptional(formData, "ownerMemberId") : undefined;
}

const PROPOSAL_CONTENT_FIELDS = [
  "title",
  "summary",
  "bodyMd",
  "priority",
  "circleId",
  "ownerMemberId",
  "includeAiSummaryRendered",
] as const;

function proposalContentExpectedVersion(formData: FormData) {
  return PROPOSAL_CONTENT_FIELDS.some((field) => formData.has(field))
    ? expectedVersionFromForm(formData)
    : undefined;
}

function expectedProposalUpdatedAtFromForm(formData: FormData) {
  const result = z.iso.datetime().safeParse(formData.get("expectedProposalUpdatedAt"));
  if (!result.success) {
    throw new AppError(400, "INVALID_INPUT", "Refresh the proposal before reviewing it.");
  }
  return result.data;
}

function redirectStaleReview(workspaceId: string, proposalId: string) {
  redirect(`/workspaces/${encodeURIComponent(workspaceId)}/proposals/${encodeURIComponent(proposalId)}?reviewChanged=1`);
}

function handleReviewError(error: unknown, workspaceId: string, proposalId: string): never {
  if (error instanceof AppError && error.code === "SOURCE_CHANGED") redirectStaleReview(workspaceId, proposalId);
  if (error instanceof AppError && error.code === "UNKNOWN_LINEAGE") {
    redirect(`/workspaces/${encodeURIComponent(workspaceId)}/proposals/${encodeURIComponent(proposalId)}?reviewUnavailable=1`);
  }
  throw error;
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

export async function createProposalAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  const ownerMemberId = ownerMemberIdFromForm(formData);
  await createProposal(actor, {
    workspaceId,
    title: asString(formData, "title"),
    bodyMd: asString(formData, "bodyMd"),
    includeAiSummary: formData.get("includeAiSummary") === "on",
    priority: asOptionalInt(formData, "priority"),
    ...(ownerMemberId !== undefined ? { ownerMemberId } : {}),
    isPrivate: formData.get("isPrivate") === "on",
    sourceTensionId: asOptional(formData, "sourceTensionId"),
    relatedActionIds: asStringArray(formData, "relatedActionIds"),
    duplicateGuard: duplicateGuardFromFormData(formData),
  });
  refresh(workspaceId);
}

export async function createProposalFromTensionAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  const ownerMemberId = ownerMemberIdFromForm(formData);
  await createProposalFromTension(actor, {
    workspaceId,
    sourceTensionId: asString(formData, "sourceTensionId"),
    title: asOptional(formData, "title"),
    summary: asOptional(formData, "summary"),
    bodyMd: asOptional(formData, "bodyMd"),
    ...(ownerMemberId !== undefined ? { ownerMemberId } : {}),
    relatedActionIds: asStringArray(formData, "relatedActionIds"),
    isPrivate: formData.has("isPrivate") ? formData.get("isPrivate") === "on" : true,
  });
  refresh(workspaceId);
}

export async function updateProposalAction(formData: FormData) {
  const expectedVersion = proposalContentExpectedVersion(formData);
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await updateProposal(actor, {
    workspaceId,
    proposalId: asString(formData, "proposalId"),
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    title: asOptional(formData, "title") ?? undefined,
    bodyMd: asOptional(formData, "bodyMd") ?? undefined,
    priority: formData.has("priority") ? (asOptionalInt(formData, "priority") ?? 0) : undefined,
    ownerMemberId: formData.has("ownerMemberId") ? asOptional(formData, "ownerMemberId") : undefined,
    includeAiSummary: formData.has("includeAiSummaryRendered") ? formData.get("includeAiSummary") === "on" : undefined,
  });
  refresh(workspaceId);
}

export async function editProposalAction(
  _state: WorkItemEditActionState,
  formData: FormData,
): Promise<WorkItemEditActionState> {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  try {
    await updateProposal(actor, {
      workspaceId,
      proposalId: asString(formData, "proposalId"),
      expectedVersion: expectedVersionFromForm(formData),
      title: asOptional(formData, "title") ?? undefined,
      bodyMd: asOptional(formData, "bodyMd") ?? undefined,
      priority: formData.has("priority") ? (asOptionalInt(formData, "priority") ?? 0) : undefined,
      ownerMemberId: formData.has("ownerMemberId") ? asOptional(formData, "ownerMemberId") : undefined,
      includeAiSummary: formData.has("includeAiSummaryRendered") ? formData.get("includeAiSummary") === "on" : undefined,
    });
  } catch (error) {
    if (error instanceof AppError && error.code === "VERSION_CONFLICT") {
      return { status: "conflict" };
    }
    throw error;
  }
  refresh(workspaceId);
  return { status: "success" };
}

async function changeReview(formData: FormData, change: "submit" | "reopen" | "draft") {
  const workspaceId = asString(formData, "workspaceId");
  await enforceDemoGuard(workspaceId);
  const actor = await requirePageActor();
  const proposalId = asString(formData, "proposalId");
  const params = { workspaceId, proposalId, expectedProposalUpdatedAt: expectedProposalUpdatedAtFromForm(formData) };
  try {
    if (change === "submit") {
      await submitProposal(actor, { ...params, autoApproveHours: asOptionalInt(formData, "autoApproveHours") });
    } else if (change === "reopen") {
      await reopenProposal(actor, params);
    } else {
      await returnProposalToDraft(actor, params);
    }
  } catch (error) {
    handleReviewError(error, workspaceId, proposalId);
  }
  finishReview(workspaceId, proposalId, formData);
}

function finishReview(workspaceId: string, proposalId: string, formData: FormData) {
  refresh(workspaceId);
  if (formData.get("reviewRetry") === "1") {
    redirect(`/workspaces/${encodeURIComponent(workspaceId)}/proposals/${encodeURIComponent(proposalId)}`);
  }
}

export async function submitProposalAction(formData: FormData) {
  await changeReview(formData, "submit");
}

export async function returnProposalToDraftAction(formData: FormData) {
  await changeReview(formData, "draft");
}

export async function reopenProposalAction(formData: FormData) {
  await changeReview(formData, "reopen");
}

export async function archiveProposalAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await archiveProposal(actor, {
    workspaceId,
    proposalId: asString(formData, "proposalId"),
  });
  refresh(workspaceId);
}

export async function resolveProposalAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  const proposalId = asString(formData, "proposalId");
  const expectedProposalUpdatedAt = expectedProposalUpdatedAtFromForm(formData);
  const file = formData.get("evidenceFile");
  // Avoid ingesting evidence from an already stale dialog. Resolution rechecks under the proposal lock.
  if (file instanceof File && file.size > 0) {
    const current = await getProposal(actor, { workspaceId, proposalId });
    if (current.updatedAt.toISOString() !== expectedProposalUpdatedAt) {
      redirectStaleReview(workspaceId, proposalId);
    }
  }
  const evidenceDocumentIds = await uploadWorkItemEvidenceDocument(actor, {
    workspaceId,
    formData,
    entityType: "Proposal",
    entityId: proposalId,
    purpose: "resolution_evidence",
  });
  await resolveProposal(actor, {
    workspaceId,
    proposalId,
    expectedProposalUpdatedAt,
    outcome: asString(formData, "outcome") as "ADOPTED" | "NOT_ADOPTED" | "WITHDRAWN",
    decisionMd: asString(formData, "decisionMd"),
    evidenceDocumentIds,
  }).catch((error: unknown) => handleReviewError(error, workspaceId, proposalId));
  finishReview(workspaceId, proposalId, formData);
}

export async function requestProposalAdviceAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  const audienceType = asString(formData, "audienceType") as AdviceRequestAudienceType;

  await createAdviceRequest(actor, {
    workspaceId,
    subjectType: "PROPOSAL",
    subjectId: asString(formData, "proposalId"),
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

export async function decideProposalApprovalAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  try {
    await recordApprovalDecision(actor, {
      workspaceId,
      expectedProposalUpdatedAt: expectedProposalUpdatedAtFromForm(formData),
      flowId: asString(formData, "flowId"),
      choice: asString(formData, "choice") as "APPROVE" | "REJECT" | "ABSTAIN" | "AGREE" | "BLOCK",
      rationale: asOptional(formData, "rationale"),
    });
  } catch (error) {
    if (error instanceof AppError && error.code === "SOURCE_CHANGED") return { status: "changed" as const };
    throw error;
  }
  refresh(workspaceId);
  return { status: "saved" as const };
}

export async function createProposalObjectionAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await createObjection(actor, {
    workspaceId,
    expectedProposalUpdatedAt: expectedProposalUpdatedAtFromForm(formData),
    flowId: asString(formData, "flowId"),
    bodyMd: asString(formData, "bodyMd"),
  }).catch((error: unknown) => handleReviewError(error, workspaceId, asString(formData, "proposalId")));
  refresh(workspaceId);
}

export async function resolveProposalObjectionAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await resolveObjection(actor, {
    workspaceId,
    flowId: asString(formData, "flowId"),
    objectionId: asString(formData, "objectionId"),
  });
  refresh(workspaceId);
}

export async function postDeliberationEntryAction(formData: FormData) {
  const _demoGuardWsId = formData.get("workspaceId") as string;
  if (_demoGuardWsId) await enforceDemoGuard(_demoGuardWsId);

  const actor = await requirePageActor();
  const workspaceId = asString(formData, "workspaceId");
  await postDeliberationEntry(actor, {
    workspaceId,
    parentType: "PROPOSAL",
    parentId: asString(formData, "proposalId"),
    entryType: asString(formData, "entryType"),
    bodyMd: asString(formData, "bodyMd"),
    targetMemberId: asOptional(formData, "targetMemberId") || undefined,
    targetCircleId: asOptional(formData, "targetCircleId") || undefined,
    adviceRequestId: asOptional(formData, "adviceRequestId") || undefined,
  });
  refresh(workspaceId);
}
