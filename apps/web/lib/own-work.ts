"use server";

import { z } from "zod";
import {
  AppError, actionRequestSource, createAction, humanMemberIdentityWhere, isGlobalOperator,
  requireBatchSource, requirePracticeSource, requireReplySource, requireReviewSource, requireShortageSource,
  requireWorkspaceMembership, resolveSingleModuleAccess,
} from "@corgtex/domain";
import { getModuleByKey } from "@corgtex/domain/modules";
import { getMcpOrigin, getSupportAuthorizationContext, prisma } from "@corgtex/shared";
import { shortageTitle } from "@/lib/shortage-title";
import { requirePageActor } from "@/lib/auth";
import { checkApiDemoGuard } from "@/lib/demo-guard";

const id = z.string().trim().min(1).max(191);
const input = z.strictObject({
  workspaceId: id, memberId: id, requestId: z.uuid(),
  batchId: z.uuid().optional(),
  replyVersion: z.int().positive().max(2_147_483_647).optional(),
  reviewedVersion: z.int().positive().max(2_147_483_647).optional(),
  shortage: z.strictObject({
    locale: z.enum(["en", "es"]), shipped: z.int().positive().max(1_000_000_000), received: z.int().nonnegative(),
  }).refine(value => value.received < value.shipped).optional(),
  reviewStepId: z.uuid().optional(),
  practice: z.strictObject({ caseId: z.uuid(), version: z.int().positive().max(2147483647) }).optional(),
  title: z.string().trim().min(1).max(160),
  bodyMd: z.string().trim().min(1).max(2000),
  dueAt: z.union([z.literal(""), z.iso.date().refine(date => !date.startsWith("0000"))]),
}).refine(({ batchId, practice, reviewStepId, shortage, replyVersion, reviewedVersion }) =>
  [batchId, practice, reviewStepId].filter(Boolean).length <= 1
    && (reviewedVersion === undefined || (replyVersion !== undefined && replyVersion < reviewedVersion))
    && [shortage, replyVersion].filter(Boolean).length <= (batchId ? 1 : 0));

export type OwnWorkInput = z.infer<typeof input>;
export type OwnWorkResult =
  | { status: "saved"; actionId: string }
  | { status: "invalid" | "conflict" | "unavailable" | "failed" };

export async function publishOwnWork(value: OwnWorkInput): Promise<OwnWorkResult> {
  if (process.env.CORGTEX_MEMBER_HOME !== "1") return { status: "unavailable" };
  const parsed = input.safeParse(value);
  if (!parsed.success) return { status: "invalid" };
  const { workspaceId, memberId, requestId, title, bodyMd, dueAt, batchId, practice, reviewStepId, shortage, replyVersion, reviewedVersion } = parsed.data;
  if (shortage && title !== shortageTitle(shortage)) return { status: "invalid" };
  const actor = await requirePageActor();
  if (actor.kind !== "user" || actor.user.isSupportAccount || isGlobalOperator(actor) || getMcpOrigin()) {
    return { status: "unavailable" };
  }

  try {
    await checkApiDemoGuard(workspaceId);
    const actionId = await prisma.$transaction(async tx => {
      const member = await requireWorkspaceMembership({ actor, workspaceId, tx });
      if (!member?.isActive || member.id !== memberId || member.id === "global-operator"
        || getSupportAuthorizationContext()?.origin) return null;
      const human = await tx.member.findFirst({
        where: {
          id: member.id, userId: actor.user.id, workspaceId, isActive: true,
          mergedIntoMemberId: null, ...humanMemberIdentityWhere(),
          user: {
            isSupportAccount: false, workspaceSupportGrants: { none: { workspaceId } },
            displayName: { not: null }, email: { not: "demo@jnj-demo.corgtex.app", mode: "insensitive" },
          },
        },
        select: { id: true },
      });
      // Actions defaults to navigation "read" for every role. createAction checks write authority.
      const actions = getModuleByKey("actions");
      if (!human || !actions || await resolveSingleModuleAccess({
        workspaceId, memberId: member.id, role: member.role, module: actions, db: tx,
      }) === "none") return null;
      const source = actionRequestSource("WEB_REQUEST", actor.user.id, "own-work:" + requestId);
      // A second device may have answered since a successful publication.
      // Only a new task needs a pending review. For a retry createAction still
      // checks the exact payload and current access to the saved Action.
      const receipt = reviewStepId && await tx.actionCreationSource.findUnique({
        where: { workspaceId_sourceType_sourceId: { workspaceId, sourceType: source.type, sourceId: source.id } },
        select: { sourceGroupId: true },
      });
      const origin = reviewStepId
        ? {
          groupId: receipt ? receipt.sourceGroupId : await requireReviewSource(tx, actor, workspaceId, reviewStepId),
          payload: { reviewStepId },
        }
        : practice ? { groupId: await requirePracticeSource(tx, actor, workspaceId, practice), payload: { practice } }
        : batchId && replyVersion ? {
          groupId: await requireReplySource(tx, actor, workspaceId, batchId, replyVersion, source.id, reviewedVersion),
          payload: { batchId, replyVersion, ...(reviewedVersion && { reviewedVersion }) },
        }
        : batchId && shortage ? {
          groupId: await requireShortageSource(tx, actor, workspaceId, batchId, shortage.shipped, source.id),
          payload: { batchId, shortage },
        }
        : batchId ? { groupId: await requireBatchSource(tx, actor, workspaceId, batchId), payload: { batchId } }
        : null;
      const action = await createAction(actor, {
        workspaceId, title, bodyMd, assigneeMemberId: member.id, isPrivate: false,
        dueAt: dueAt ? new Date(dueAt) : null,
        source: origin ? { ...source, groupId: origin.groupId } : source,
        // Reusing a request for another source must conflict, even with identical notes.
        ...(origin && { sourcePayload: origin.payload }),
        _tx: tx,
      });
      return action.id;
    }, { isolationLevel: "Serializable" });
    return actionId ? { status: "saved", actionId } : { status: "unavailable" };
  } catch (error) {
    if (error instanceof AppError) {
      if (error.status === 400 || error.status === 422) return { status: "invalid" };
      if (error.status === 409) return { status: "conflict" };
      if ([401, 403, 404].includes(error.status)) return { status: "unavailable" };
    }
    return { status: "failed" };
  }
}
