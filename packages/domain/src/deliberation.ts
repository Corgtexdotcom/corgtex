import { DigestReadRelease } from "./digest-lineage";
import type { AdviceRequest, DeliberationEntry, Prisma } from "@prisma/client";
import type { AppActor } from "@corgtex/shared";
import { prisma } from "@corgtex/shared";
import { requireWorkspaceMembership, actorUserIdForWorkspace } from "./auth";
import { invariant } from "./errors";
import { appendEvents } from "./events";
import { captureArtifactInputProof, readableArtifactIds, type LineageInput } from "./source-lineage";
import { requireTaskSourceRevisions, reviewedTaskSources, type ExpectedTaskSources } from "./actions";
import { prepareProducerLineage, finishProducerLineage, type ProducerLineageParams } from "./producer-lineage";
import { humanMemberIdentityWhere } from "./member-identity";
import { createNotificationIntent } from "./notifications";
import { resolveAdviceRequestRequesterUsers } from "./advice-requests";
import { activeRoleAssignmentWhere } from "./role-assignment-activity";
import { acquireWorkItemAdvisoryLock, getParentWorkItemVersion } from "./work-item-versions";
import { lockWorkspaceMembership } from "./workspace-support-access";

const VALID_ENTRY_TYPES = ["REACTION", "OBJECTION"];
const VALID_PARENT_TYPES = ["PROPOSAL", "TENSION", "MEETING", "BRAIN_ARTICLE", "ACTION"];
const MENTION_PATTERN = /(^|[^\p{L}\p{N}_])@([\p{L}\p{N}][\p{L}\p{N}._-]{0,80})/gu;
const NOTIFICATION_EXCERPT_LIMIT = 240;
type LinkedAdviceRequest = AdviceRequest & {
  process: { subjectType: string; subjectId: string };
  recipients: Array<{ memberId: string }>;
};
const userProofSelect = { id: true, email: true, displayName: true, bio: true, avatarUrl: true,
  linkedinUrl: true, websiteUrl: true } as const;
const deliberationEntryListInclude = {
  author: { select: userProofSelect },
  targetCircle: true,
  targetMember: { include: { user: { select: userProofSelect } } },
} as const;
type JoinedDeliberationEntry = Prisma.DeliberationEntryGetPayload<{ include: typeof deliberationEntryListInclude }>;
type UserLabel = Pick<JoinedDeliberationEntry["author"], "id" | "displayName" | "email">;
type ListedDeliberationEntry = DeliberationEntry & {
  author: UserLabel | null;
  targetCircle: { id: string; name: string } | null;
  targetMember: (Omit<NonNullable<JoinedDeliberationEntry["targetMember"]>, "user"> & { user: UserLabel }) | null;
};
const userLabel = (user: UserLabel): UserLabel => ({ id: user.id, displayName: user.displayName, email: user.email });

async function releaseDeliberationEntries(actor: AppActor, workspaceId: string, entries: JoinedDeliberationEntry[]) {
  const release = new DigestReadRelease(actor, workspaceId);
  const admitted = (await release.capture("DeliberationEntry", entries)).records;
  const users = [...new Map(admitted.flatMap(entry => [entry.author, entry.targetMember?.user])
    .filter((user): user is NonNullable<typeof user> => !!user).map(user => [user.id, user])).values()];
  const readableUsers = new Set((await release.capture("User", users)).records.map(user => user.id));
  const members = [...new Map(admitted.flatMap(entry => entry.targetMember?.isActive
    && readableUsers.has(entry.targetMember.userId) ? [{ ...entry.targetMember, user: userLabel(entry.targetMember.user) }] : [])
    .map(member => [member.id, member])).values()];
  const readableMembers = new Set((await release.capture("Member", members)).records.map(member => member.id));
  const circles = [...new Map(admitted.flatMap(entry => entry.targetCircle && !entry.targetCircle.archivedAt
    ? [entry.targetCircle] : []).map(circle => [circle.id, circle])).values()];
  const readableCircles = new Set((await release.capture("Circle", circles)).records.map(circle => circle.id));
  const result: ListedDeliberationEntry[] = admitted.map(entry => ({ ...entry,
    author: entry.author && readableUsers.has(entry.author.id) ? userLabel(entry.author) : null,
    targetMember: entry.targetMember && readableMembers.has(entry.targetMember.id)
      ? { ...entry.targetMember, user: userLabel(entry.targetMember.user) } : null,
    targetCircle: entry.targetCircle && readableCircles.has(entry.targetCircle.id)
      ? { id: entry.targetCircle.id, name: entry.targetCircle.name } : null,
  }));
  return release.finish(result);
}
type DeliberationEntryRecord = DeliberationEntry;

function validateEntryType(entryType: string) {
  invariant(VALID_ENTRY_TYPES.includes(entryType), 400, "INVALID_INPUT", `Invalid entryType: ${entryType}`);
}

async function assertDeliberationAllowedForParent(tx: Prisma.TransactionClient, params: {
  workspaceId: string;
  parentType: string;
  parentId: string;
  entryType: string;
}) {
  if (params.parentType !== "PROPOSAL") return;

  await acquireWorkItemAdvisoryLock(tx, "Proposal", params.parentId);
  const parent = await tx.proposal.findFirst({
    where: { id: params.parentId, workspaceId: params.workspaceId },
    select: { status: true, archivedAt: true },
  });
  invariant(parent, 404, "NOT_FOUND", "Proposal not found.");
  invariant(!parent.archivedAt, 400, "INVALID_STATE", "Archived proposals cannot accept new deliberation.");
  invariant(
    parent.status === "OPEN" || parent.status === "RESOLVED",
    400,
    "INVALID_STATE",
    "Deliberation is only available on open or resolved proposals.",
  );
  invariant(
    parent.status !== "RESOLVED" || params.entryType === "REACTION",
    400,
    "INVALID_STATE",
    "Resolved proposals only accept reaction comments.",
  );
}

function actorLabel(actor: AppActor) {
  if (actor.kind === "user") {
    return actor.user.displayName || actor.user.email || "Someone";
  }
  return actor.label || "Corgtex";
}

function parentLabel(parentType: string) {
  if (parentType === "BRAIN_ARTICLE") return "Brain article";
  return parentType.toLocaleLowerCase().replace(/_/g, " ");
}

function parentEntityType(parentType: string) {
  if (parentType === "TENSION") return "Tension";
  if (parentType === "PROPOSAL") return "Proposal";
  if (parentType === "ACTION") return "Action";
  if (parentType === "MEETING") return "Meeting";
  if (parentType === "BRAIN_ARTICLE") return "BrainArticle";
  return parentType;
}

function normalizeMentionAlias(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase()
    .replace(/^@+/, "")
    .trim()
    .replace(/[^\p{L}\p{N}._-]+/gu, "");
}

function mentionTokens(bodyMd: string) {
  const tokens = new Set<string>();
  for (const match of bodyMd.matchAll(MENTION_PATTERN)) {
    const alias = normalizeMentionAlias(match[2]);
    if (alias) tokens.add(alias);
  }
  return tokens;
}

function memberAliasCandidates(member: { user: { displayName: string | null; email: string } }) {
  const aliases = new Set<string>();
  const emailAlias = normalizeMentionAlias(member.user.email.split("@")[0] ?? "");
  if (emailAlias) {
    aliases.add(emailAlias);
    const compactEmailAlias = normalizeMentionAlias(emailAlias.replace(/[._-]+/g, ""));
    if (compactEmailAlias) aliases.add(compactEmailAlias);
  }

  const name = member.user.displayName?.trim();
  if (name) {
    const nameParts = name
      .normalize("NFKD")
      .replace(/\p{Diacritic}/gu, "")
      .split(/[^\p{L}\p{N}]+/gu)
      .map((part) => normalizeMentionAlias(part))
      .filter(Boolean);
    for (const part of nameParts) aliases.add(part);
    if (nameParts.length > 1) {
      aliases.add(nameParts.join(""));
      aliases.add(nameParts.join("."));
      aliases.add(nameParts.join("-"));
      aliases.add(nameParts.join("_"));
    }
  }

  return aliases;
}

async function resolveMentionedUserIds(tx: Prisma.TransactionClient, params: {
  workspaceId: string;
  bodyMd: string;
  authorUserId: string;
  explicitTargetUserId?: string | null;
  explicitTargetUserIds?: string[];
  skipManualMentions?: boolean;
}) {
  const userIds = new Set<string>();
  for (const userId of [params.explicitTargetUserId, ...(params.explicitTargetUserIds ?? [])]) {
    if (userId && userId !== params.authorUserId) userIds.add(userId);
  }
  if (params.skipManualMentions) {
    return Array.from(userIds);
  }

  const tokens = mentionTokens(params.bodyMd);
  if (tokens.size === 0) {
    return Array.from(userIds);
  }

  const members = await tx.member.findMany({
    where: {
      workspaceId: params.workspaceId,
      isActive: true,
      ...humanMemberIdentityWhere(),
    },
    include: {
      user: {
        select: {
          id: true,
          displayName: true,
          email: true,
        },
      },
    },
  });

  const aliases = new Map<string, Set<string>>();
  for (const member of members) {
    if (member.userId === params.authorUserId || !member.user) continue;
    for (const alias of memberAliasCandidates(member)) {
      const existing = aliases.get(alias) ?? new Set<string>();
      existing.add(member.userId);
      aliases.set(alias, existing);
    }
  }

  for (const token of tokens) {
    const matchedUserIds = aliases.get(token);
    if (matchedUserIds?.size === 1) {
      userIds.add(Array.from(matchedUserIds)[0]);
    }
  }

  return Array.from(userIds);
}

async function circleTargetUserIds(tx: Prisma.TransactionClient, params: {
  workspaceId: string;
  circleId: string;
  authorUserId: string;
}) {
  const assignments = await tx.roleAssignment.findMany({
    where: {
      ...activeRoleAssignmentWhere(),
      role: { circleId: params.circleId },
      member: {
        workspaceId: params.workspaceId,
        isActive: true,
        ...humanMemberIdentityWhere(),
      },
    },
    select: { member: { select: { userId: true } } },
  });
  return Array.from(new Set(assignments
    .map((assignment) => assignment.member.userId)
    .filter((userId) => userId !== params.authorUserId)));
}

async function parentNotificationContext(tx: Prisma.TransactionClient, params: {
  workspaceId: string;
  parentType: string;
  parentId: string;
}) {
  if (params.parentType === "TENSION") {
    const parent = await tx.tension.findFirst({ where: { id: params.parentId, workspaceId: params.workspaceId }, select: { title: true, isPrivate: true } });
    return { title: parent && !parent.isPrivate ? parent.title : null, includeBody: !parent?.isPrivate };
  }
  if (params.parentType === "PROPOSAL") {
    const parent = await tx.proposal.findFirst({ where: { id: params.parentId, workspaceId: params.workspaceId }, select: { title: true, isPrivate: true } });
    return { title: parent && !parent.isPrivate ? parent.title : null, includeBody: !parent?.isPrivate };
  }
  if (params.parentType === "ACTION") {
    const parent = await tx.action.findFirst({ where: { id: params.parentId, workspaceId: params.workspaceId }, select: { title: true, isPrivate: true } });
    return { title: parent && !parent.isPrivate ? parent.title : null, includeBody: !parent?.isPrivate };
  }
  if (params.parentType === "MEETING") {
    const parent = await tx.meeting.findUnique({ where: { id: params.parentId }, select: { title: true, workspaceId: true } });
    return { title: parent?.workspaceId === params.workspaceId ? parent.title : null, includeBody: true };
  }
  if (params.parentType === "BRAIN_ARTICLE") {
    const parent = await tx.brainArticle.findUnique({ where: { id: params.parentId }, select: { title: true, workspaceId: true } });
    return { title: parent?.workspaceId === params.workspaceId ? parent.title : null, includeBody: true };
  }
  return { title: null, includeBody: true };
}

async function publicReplyParent(tx: Prisma.TransactionClient, params: {
  workspaceId: string;
  parentType: string;
  parentId: string;
}) {
  const where = { id: params.parentId, workspaceId: params.workspaceId };
  const select = { authorUserId: true, title: true, status: true, isPrivate: true, archivedAt: true } as const;
  const parent = params.parentType === "PROPOSAL"
    ? await tx.proposal.findFirst({ where, select })
    : params.parentType === "TENSION"
      ? await tx.tension.findFirst({ where, select })
      : null;
  if (!parent || parent.isPrivate || parent.archivedAt || parent.status === "DRAFT") return null;
  return parent;
}

function notificationExcerpt(bodyMd: string) {
  const normalized = bodyMd.replace(/\s+/g, " ").trim();
  if (normalized.length <= NOTIFICATION_EXCERPT_LIMIT) return normalized;
  return `${normalized.slice(0, NOTIFICATION_EXCERPT_LIMIT - 3).trimEnd()}...`;
}

async function findActorMember(tx: Prisma.TransactionClient, workspaceId: string, actorUserId: string) {
  return tx.member.findFirst({
    where: {
      workspaceId,
      userId: actorUserId,
      isActive: true,
    },
    select: { id: true },
  });
}

async function isMemberOfTargetCircle(tx: Prisma.TransactionClient, memberId: string | null | undefined, circleId: string | null) {
  if (!memberId || !circleId) return false;
  const assignment = await tx.roleAssignment.findFirst({
    where: {
      memberId,
      role: {
        circleId,
      },
    },
    select: { id: true },
  });
  return Boolean(assignment);
}

async function isAdviceRequestAudienceMember(tx: Prisma.TransactionClient, params: {
  request: LinkedAdviceRequest;
  actorUserId: string;
  actorMemberId: string | null;
  workspaceId: string;
}) {
  if (!params.actorMemberId || params.request.requestedByUserId === params.actorUserId) {
    return false;
  }

  if (params.request.audienceType === "MEMBERS") {
    return params.request.recipients.some((recipient) => recipient.memberId === params.actorMemberId);
  }

  if (params.request.audienceType === "WORKSPACE") {
    return true;
  }

  if (params.request.audienceType === "CIRCLE" && params.request.targetCircleId) {
    const assignment = await tx.roleAssignment.findFirst({
      where: {
        memberId: params.actorMemberId,
        ...activeRoleAssignmentWhere(),
        role: {
          archivedAt: null,
          circleId: params.request.targetCircleId,
          circle: {
            workspaceId: params.workspaceId,
            archivedAt: null,
          },
        },
      },
      select: { id: true },
    });
    return Boolean(assignment);
  }

  return false;
}

async function isTargetedActor(tx: Prisma.TransactionClient, params: {
  entry: Pick<DeliberationEntryRecord, "targetMemberId" | "targetCircleId">;
  actorMemberId?: string | null;
}) {
  if (!params.actorMemberId) return false;
  if (params.entry.targetMemberId && params.entry.targetMemberId === params.actorMemberId) return true;
  return isMemberOfTargetCircle(tx, params.actorMemberId, params.entry.targetCircleId);
}

async function isResponsibleForParent(tx: Prisma.TransactionClient, params: {
  workspaceId: string;
  entry: Pick<DeliberationEntryRecord, "parentType" | "parentId">;
  actorUserId: string;
  actorMemberId?: string | null;
}) {
  if (params.entry.parentType === "PROPOSAL") {
    const parent = await tx.proposal.findUnique({ where: { id: params.entry.parentId }, select: { authorUserId: true } });
    return parent?.authorUserId === params.actorUserId;
  }
  if (params.entry.parentType === "TENSION") {
    const parent = await tx.tension.findUnique({ where: { id: params.entry.parentId }, select: { authorUserId: true, assigneeMemberId: true } });
    return parent?.authorUserId === params.actorUserId || (!!params.actorMemberId && parent?.assigneeMemberId === params.actorMemberId);
  }
  if (params.entry.parentType === "ACTION") {
    const parent = await tx.action.findUnique({ where: { id: params.entry.parentId }, select: { authorUserId: true, assigneeMemberId: true } });
    return parent?.authorUserId === params.actorUserId || (!!params.actorMemberId && parent?.assigneeMemberId === params.actorMemberId);
  }
  if (params.entry.parentType === "MEETING") {
    const parent = await tx.meeting.findUnique({ where: { id: params.entry.parentId }, select: { participantIds: true } });
    return parent?.participantIds.includes(params.actorUserId) ?? false;
  }
  if (params.entry.parentType === "BRAIN_ARTICLE") {
    const parent = await tx.brainArticle.findUnique({ where: { id: params.entry.parentId }, select: { ownerMemberId: true } });
    return !!params.actorMemberId && parent?.ownerMemberId === params.actorMemberId;
  }
  return false;
}

async function assertCanManageDeliberationEntry(tx: Prisma.TransactionClient, params: {
  workspaceId: string;
  actorUserId: string;
  actorMemberId?: string | null;
  isAdmin: boolean;
  entry: DeliberationEntryRecord;
  action: "edit" | "resolve";
}) {
  const isEntryAuthor = params.entry.authorUserId === params.actorUserId;
  const isTargeted = await isTargetedActor(tx, {
    entry: params.entry,
    actorMemberId: params.actorMemberId,
  });
  const isParentResponsible = await isResponsibleForParent(tx, {
    workspaceId: params.workspaceId,
    entry: params.entry,
    actorUserId: params.actorUserId,
    actorMemberId: params.actorMemberId,
  });

  invariant(
    params.isAdmin || isEntryAuthor || isTargeted || isParentResponsible,
    403,
    "FORBIDDEN",
    params.action === "edit"
      ? "Only the entry author, target, parent owner, assigned member, or a workspace admin can edit this entry."
      : "Only the entry author, target, parent owner, assigned member, or a workspace admin can resolve this entry.",
  );
}

export async function postDeliberationEntry(actor: AppActor, params: ProducerLineageParams & {
  workspaceId: string;
  parentType: string;
  parentId: string;
  entryType: string;
  bodyMd?: string;
  targetMemberId?: string;
  targetCircleId?: string;
  adviceRequestId?: string;
  actionReview?: ExpectedTaskSources & { memberId: string; expectedVersion: number; expectedUpdatedAt: string };
}, transaction?: Prisma.TransactionClient) {
  const initialMembership = await requireWorkspaceMembership({ actor, workspaceId: params.workspaceId, tx: transaction });
  const authorUserId = await actorUserIdForWorkspace(actor, params.workspaceId);

  validateEntryType(params.entryType);
  invariant(VALID_PARENT_TYPES.includes(params.parentType), 400, "INVALID_INPUT", `Invalid parentType: ${params.parentType}`);
  // Never turn a reviewed invitation reply into a public comment if its link was lost.
  invariant(!params.actionReview || (params.parentType === "ACTION" && params.adviceRequestId),
    400, "INVALID_INPUT", "An actionReview requires a task invitation.");

  const bodyMd = params.bodyMd?.trim() || "";
  invariant(bodyMd.length > 0, 400, "INVALID_INPUT", "Deliberation entries require a non-empty bodyMd.");
  invariant(!(params.targetMemberId && params.targetCircleId), 400, "INVALID_INPUT", "Choose either a person or a circle target, not both.");

  // A focused reply must share the transaction that locked and verified its assignment.
  const run = async (tx: Prisma.TransactionClient) => {
    let explicitTargetUserId: string | null = null;
    let explicitTargetUserIds: string[] = [];
    let skipManualMentionParsing = false;
    let linkedAdviceRequest: LinkedAdviceRequest | null = null;
    let completesAdviceRequest = false;
    if (params.adviceRequestId) {
      if (params.parentType === "ACTION") {
        await acquireWorkItemAdvisoryLock(tx, "Action", params.parentId);
        await tx.$queryRaw`SELECT id FROM "Action" WHERE "workspaceId" = ${params.workspaceId} AND id = ${params.parentId} FOR SHARE`;
      }
      // Serialize replies against other replies and withdrawal before reading the active version.
      await tx.$queryRaw`SELECT id FROM "AdviceRequest"
        WHERE "workspaceId" = ${params.workspaceId} AND id = ${params.adviceRequestId} FOR UPDATE`;
      linkedAdviceRequest = await tx.adviceRequest.findUnique({
        where: { id: params.adviceRequestId },
        include: {
          recipients: { select: { memberId: true } },
          process: { select: { subjectType: true, subjectId: true } },
        },
      });
      invariant(
        linkedAdviceRequest
          && linkedAdviceRequest.workspaceId === params.workspaceId
          && linkedAdviceRequest.status === "ACTIVE",
        400,
        "INVALID_INPUT",
        "Advice request must be active and belong to this workspace.",
      );
      invariant(
        linkedAdviceRequest.process.subjectType === params.parentType
          && linkedAdviceRequest.process.subjectId === params.parentId,
        400,
        "INVALID_INPUT",
        "Advice request must belong to the deliberation parent.",
      );
      let membership = initialMembership;
      if (params.parentType === "ACTION") {
        // Lock the task and invitation first, then use the same exclusive
        // membership lock as role changes. A shared lock can deadlock when
        // recording the answer later requires an exclusive workspace lock.
        await lockWorkspaceMembership(tx, params.workspaceId);
        membership = await requireWorkspaceMembership({ actor, workspaceId: params.workspaceId, tx });
      }
      completesAdviceRequest = await isAdviceRequestAudienceMember(tx, {
        request: linkedAdviceRequest,
        actorUserId: authorUserId,
        actorMemberId: membership?.id ?? null,
        workspaceId: params.workspaceId,
      });
      if (params.parentType === "ACTION") {
        // An invitation belongs to its original audience. Assignment alone
        // neither grants access nor takes it away after the task is complete.
        const { workspaceId, parentId: id, actionReview: review } = params;
        invariant(completesAdviceRequest && membership
          && (await readableArtifactIds(actor, workspaceId, "AdviceRequest", [linkedAdviceRequest], tx)).has(linkedAdviceRequest.id),
          404, "NOT_FOUND", "Request unavailable.");
        invariant(review, 400, "INVALID_INPUT", "Include the reviewed task and linked revisions in actionReview.");
        invariant(review.memberId === membership.id, 404, "NOT_FOUND", "Request unavailable.");
        const action = await tx.action.findFirst({ where: { id, workspaceId, isPrivate: false, archivedAt: null, duplicateOfActionId: null } });
        invariant(action && ["OPEN", "IN_PROGRESS", "COMPLETED"].includes(action.status)
          && (await readableArtifactIds(actor, workspaceId, "Action", [action], tx)).has(id),
          404, "NOT_FOUND", "Task unavailable.");
        invariant(action.version === review.expectedVersion && action.updatedAt.toISOString() === review.expectedUpdatedAt,
          409, "SOURCE_CHANGED", "Review the current task.");
        await requireTaskSourceRevisions(tx, actor, action, membership, reviewedTaskSources(review));
      }
    }

    if (params.targetMemberId) {
      const targetMember = await tx.member.findUnique({ where: { id: params.targetMemberId } });
      invariant(targetMember && targetMember.workspaceId === params.workspaceId && targetMember.isActive, 400, "INVALID_INPUT", "Target member must belong to this workspace.");
      explicitTargetUserId = targetMember.userId;
    }
    if (params.targetCircleId) {
      const targetCircle = await tx.circle.findUnique({ where: { id: params.targetCircleId } });
      invariant(targetCircle && targetCircle.workspaceId === params.workspaceId && !targetCircle.archivedAt, 400, "INVALID_INPUT", "Target circle must belong to this workspace.");
      explicitTargetUserIds = await circleTargetUserIds(tx, {
        workspaceId: params.workspaceId,
        circleId: targetCircle.id,
        authorUserId,
      });
      skipManualMentionParsing = true;
    }
    // A general task reply changes the evidence an assignee reviews before
    // completing work, even though it does not increment the action version.
    if (params.parentType === "ACTION" && !params.targetMemberId && !params.targetCircleId && !params.adviceRequestId) {
      await acquireWorkItemAdvisoryLock(tx, "Action", params.parentId);
    }
    await assertDeliberationAllowedForParent(tx, {
      workspaceId: params.workspaceId,
      parentType: params.parentType,
      parentId: params.parentId,
      entryType: params.entryType,
    });

    const parentVersion = await getParentWorkItemVersion(tx, {
      workspaceId: params.workspaceId,
      parentType: params.parentType,
      parentId: params.parentId,
    });

    const receipt = await prepareProducerLineage({ tx, actor, workspaceId: params.workspaceId, capture: params });
    const entry = await tx.deliberationEntry.create({
      data: {
        workspaceId: params.workspaceId,
        parentType: params.parentType,
        parentId: params.parentId,
        authorUserId,
        entryType: params.entryType,
        bodyMd,
        parentVersion,
        targetMemberId: params.targetMemberId || null,
        targetCircleId: params.targetCircleId || null,
        adviceRequestId: linkedAdviceRequest?.id ?? null,
      }
    });

    await finishProducerLineage({ tx, actor, workspaceId: params.workspaceId,
      artifact: { kind: "DeliberationEntry", id: entry.id }, content: entry, receipt });

    await tx.auditLog.create({
      data: {
        workspaceId: params.workspaceId,
        actorUserId: authorUserId,
        action: "deliberation.entry_posted",
        entityType: "DeliberationEntry",
        entityId: entry.id,
        meta: { parentType: params.parentType, parentId: params.parentId, entryType: params.entryType, parentVersion }
      }
    });

    if (linkedAdviceRequest && completesAdviceRequest) {
      const artifact = { kind: "AdviceRequest" as const, id: linkedAdviceRequest.id };
      const requestReceipt = await prepareProducerLineage({ tx, actor, workspaceId: params.workspaceId,
        artifact, before: linkedAdviceRequest, allowSystemTransition: true });
      const completed = await tx.adviceRequest.update({
        where: { id: linkedAdviceRequest.id },
        data: {
          status: "COMPLETED",
          completedAt: new Date(),
        },
      });
      await finishProducerLineage({ tx, actor, workspaceId: params.workspaceId,
        artifact, content: completed, receipt: requestReceipt });
      await tx.auditLog.create({
        data: {
          workspaceId: params.workspaceId,
          actorUserId: authorUserId,
          action: "advice.request.completed",
          entityType: "AdviceRequest",
          entityId: linkedAdviceRequest.id,
          meta: {
            processId: linkedAdviceRequest.processId,
            completedBy: "reply",
            entryId: entry.id,
          },
        },
      });
    }

    const notificationCapture = async (parentTitle?: string | null) => {
      const inputs: Array<LineageInput & { snapshot?: Record<string, unknown> }> = [
        { kind: "DeliberationEntry", id: entry.id, snapshot: entry },
        ...(actor.kind === "user" ? [{ kind: "User" as const, id: actor.user.id, snapshot: actor.user }] : []),
        ...(parentTitle ? [{ kind: parentEntityType(params.parentType) as LineageInput["kind"],
          id: params.parentId, snapshot: { title: parentTitle } }] : []),
      ];
      try {
        return { lineageActor: actor, lineageRoots: await captureArtifactInputProof(actor, params.workspaceId, inputs, tx) };
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error)
          || !["UNKNOWN_LINEAGE", "SOURCE_CHANGED", "SOURCE_RESTRICTED"].includes(String(error.code))) throw error;
        // Preserve the source operation without certifying copied notification text.
        return { lineageActor: actor };
      }
    };
    if (receipt.mode !== "UNKNOWN") {
      const mentionedUserIds = await resolveMentionedUserIds(tx, {
        workspaceId: params.workspaceId,
        bodyMd,
        authorUserId,
        explicitTargetUserId,
        explicitTargetUserIds,
        skipManualMentions: skipManualMentionParsing,
      });
      const publicParent = await publicReplyParent(tx, params);
      const adviceReplyRecipients = linkedAdviceRequest && publicParent
        ? await resolveAdviceRequestRequesterUsers(tx, {
          workspaceId: params.workspaceId,
          adviceRequestId: linkedAdviceRequest.id,
          excludeUserIds: [authorUserId],
        })
        : [];
      const replyParent = publicParent && !adviceReplyRecipients.some((recipient) => recipient.userId === publicParent.authorUserId)
        ? publicParent
        : null;
      let parentAuthorMentionNotified = false;
      if (mentionedUserIds.length > 0) {
        const context = await parentNotificationContext(tx, {
          workspaceId: params.workspaceId,
          parentType: params.parentType,
          parentId: params.parentId,
        });
        const mentionNotification = {
          ...await notificationCapture(context.title),
          workspaceId: params.workspaceId,
          type: "deliberation.mention",
          actorUserId: authorUserId,
          entityType: parentEntityType(params.parentType),
          entityId: params.parentId,
          title: `${actorLabel(actor)} mentioned you in a ${parentLabel(params.parentType)}${context.title ? `: ${context.title}` : ""}`,
          bodyMd: context.includeBody ? notificationExcerpt(bodyMd) : null,
          priority: "HIGH" as const,
        };
        const parentAuthorWasMentioned = replyParent && mentionedUserIds.includes(replyParent.authorUserId);
        if (parentAuthorWasMentioned) {
          const result = await createNotificationIntent(tx, {
            ...mentionNotification,
            recipientUserIds: [replyParent.authorUserId],
          });
          parentAuthorMentionNotified = result.count > 0;
        }
        const remainingRecipients = parentAuthorWasMentioned
          ? mentionedUserIds.filter((userId) => userId !== replyParent.authorUserId)
          : mentionedUserIds;
        if (remainingRecipients.length > 0) {
          await createNotificationIntent(tx, { ...mentionNotification, recipientUserIds: remainingRecipients });
        }
      }

      if (replyParent
        && replyParent.authorUserId !== authorUserId
        && !parentAuthorMentionNotified) {
        await createNotificationIntent(tx, {
          workspaceId: params.workspaceId,
          type: "deliberation.reply",
          ...await notificationCapture(replyParent.title),
          recipientUserIds: [replyParent.authorUserId],
          actorUserId: authorUserId,
          entityType: parentEntityType(params.parentType),
          entityId: params.parentId,
          title: `${actorLabel(actor)} replied to your ${parentLabel(params.parentType)}: ${replyParent.title}`,
          bodyMd: notificationExcerpt(bodyMd),
          priority: "NORMAL",
          dedupeKey: `deliberation-reply:${entry.id}`,
        });
      }
    }

    await appendEvents(tx, [
      {
        workspaceId: params.workspaceId,
        type: "deliberation.entry_posted",
        aggregateType: "DeliberationEntry",
        aggregateId: entry.id,
        payload: {
          entryId: entry.id,
          parentType: params.parentType,
          parentId: params.parentId,
          entryType: params.entryType,
          parentVersion,
        }
      },
      ...(linkedAdviceRequest ? [{
        workspaceId: params.workspaceId,
        type: "advice.reply_posted",
        aggregateType: "DeliberationEntry",
        aggregateId: entry.id,
        payload: {
          adviceRequestId: linkedAdviceRequest.id,
          entryId: entry.id,
          parentType: params.parentType,
          parentId: params.parentId,
          entryType: params.entryType,
          authorUserId,
        },
      }] : []),
      ...(linkedAdviceRequest && completesAdviceRequest ? [{
        workspaceId: params.workspaceId,
        type: "advice.request.completed",
        aggregateType: "AdviceRequest",
        aggregateId: linkedAdviceRequest.id,
        payload: {
          adviceRequestId: linkedAdviceRequest.id,
          processId: linkedAdviceRequest.processId,
          completedBy: "reply",
          entryId: entry.id,
          authorUserId,
        },
      }] : []),
    ]);

    return entry;
  };
  return transaction ? run(transaction) : prisma.$transaction(run);
}

async function lockEntryForUpdate(tx: Prisma.TransactionClient, workspaceId: string, entryId: string) {
  // Parent identity is immutable. Take the action lock before any child row
  // lock so edits, resolutions and completion all serialize in the same order.
  const taskReply = await tx.deliberationEntry.findFirst({
    where: { id: entryId, workspaceId, parentType: "ACTION", targetMemberId: null, targetCircleId: null, adviceRequestId: null },
    select: { parentId: true },
  });
  if (taskReply) await acquireWorkItemAdvisoryLock(tx, "Action", taskReply.parentId);
  await tx.$queryRaw`SELECT id FROM "DeliberationEntry" WHERE id = ${entryId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
}

export async function resolveDeliberationEntry(actor: AppActor, params: ProducerLineageParams & {
  workspaceId: string;
  entryId: string;
  resolvedNote: string;
}) {
  const membership = await requireWorkspaceMembership({ actor, workspaceId: params.workspaceId });
  const actorUserId = await actorUserIdForWorkspace(actor, params.workspaceId);
  const isAdmin = membership ? membership.role === "ADMIN" : actor.kind === "agent";
  const resolvedNote = params.resolvedNote?.trim() || "";
  invariant(resolvedNote.length > 0, 400, "INVALID_INPUT", "Resolution note is required.");

  return prisma.$transaction(async (tx) => {
    await lockEntryForUpdate(tx, params.workspaceId, params.entryId);
    const entry = await tx.deliberationEntry.findUnique({
      where: { id: params.entryId }
    });

    invariant(entry && entry.workspaceId === params.workspaceId, 404, "NOT_FOUND", "Entry not found.");
    const actorMember = await findActorMember(tx, params.workspaceId, actorUserId);
    await assertCanManageDeliberationEntry(tx, {
      workspaceId: params.workspaceId,
      actorUserId,
      actorMemberId: actorMember?.id,
      isAdmin,
      entry,
      action: "resolve",
    });

    const receipt = await prepareProducerLineage({ tx, actor, workspaceId: params.workspaceId,
      artifact: { kind: "DeliberationEntry", id: entry.id }, before: entry, capture: params });
    const updated = await tx.deliberationEntry.update({
      where: { id: entry.id },
      data: {
        resolvedAt: new Date(),
        resolvedNote,
      }
    });

    await finishProducerLineage({ tx, actor, workspaceId: params.workspaceId,
      artifact: { kind: "DeliberationEntry", id: updated.id }, content: updated, receipt });

    await tx.auditLog.create({
      data: {
        workspaceId: params.workspaceId,
        actorUserId: actorUserId,
        action: "deliberation.entry_resolved",
        entityType: "DeliberationEntry",
        entityId: entry.id,
        meta: {}
      }
    });

    return updated;
  });
}

export async function updateDeliberationEntry(actor: AppActor, params: ProducerLineageParams & {
  workspaceId: string;
  entryId: string;
  entryType?: string;
  bodyMd?: string;
}) {
  const membership = await requireWorkspaceMembership({ actor, workspaceId: params.workspaceId });
  const actorUserId = await actorUserIdForWorkspace(actor, params.workspaceId);
  const isAdmin = membership ? membership.role === "ADMIN" : actor.kind === "agent";

  return prisma.$transaction(async (tx) => {
    await lockEntryForUpdate(tx, params.workspaceId, params.entryId);
    const entry = await tx.deliberationEntry.findUnique({
      where: { id: params.entryId },
    });

    invariant(entry && entry.workspaceId === params.workspaceId, 404, "NOT_FOUND", "Entry not found.");
    invariant(!entry.resolvedAt, 400, "INVALID_STATE", "Resolved deliberation entries cannot be edited.");

    const actorMember = await findActorMember(tx, params.workspaceId, actorUserId);
    await assertCanManageDeliberationEntry(tx, {
      workspaceId: params.workspaceId,
      actorUserId,
      actorMemberId: actorMember?.id,
      isAdmin,
      entry,
      action: "edit",
    });

    const data: Record<string, string> = {};
    if (params.entryType !== undefined) {
      validateEntryType(params.entryType);
      if (params.entryType !== entry.entryType) {
        await assertDeliberationAllowedForParent(tx, {
          workspaceId: params.workspaceId,
          parentType: entry.parentType,
          parentId: entry.parentId,
          entryType: params.entryType,
        });
      }
      data.entryType = params.entryType;
    }
    if (params.bodyMd !== undefined) {
      const bodyMd = params.bodyMd.trim();
      invariant(bodyMd.length > 0, 400, "INVALID_INPUT", "Deliberation entries require a non-empty bodyMd.");
      data.bodyMd = bodyMd;
    }

    const changedFields = Object.keys(data).filter((field) => entry[field as keyof typeof entry] !== data[field]);
    if (changedFields.length === 0) return entry;

    const receipt = await prepareProducerLineage({ tx, actor, workspaceId: params.workspaceId,
      artifact: { kind: "DeliberationEntry", id: entry.id }, before: entry, capture: params });
    const updated = await tx.deliberationEntry.update({
      where: { id: entry.id },
      data,
    });

    await finishProducerLineage({ tx, actor, workspaceId: params.workspaceId,
      artifact: { kind: "DeliberationEntry", id: updated.id }, content: updated, receipt });

    await tx.auditLog.create({
      data: {
        workspaceId: params.workspaceId,
        actorUserId,
        action: "deliberation.entry_updated",
        entityType: "DeliberationEntry",
        entityId: entry.id,
        meta: {
          parentType: entry.parentType,
          parentId: entry.parentId,
          changedFields,
          previousState: {
            entryType: entry.entryType,
            bodyMd: entry.bodyMd,
          },
        },
      },
    });

    await appendEvents(tx, [
      {
        workspaceId: params.workspaceId,
        type: "deliberation.entry_updated",
        aggregateType: "DeliberationEntry",
        aggregateId: entry.id,
        payload: {
          entryId: entry.id,
          parentType: entry.parentType,
          parentId: entry.parentId,
          changedFields,
        },
      },
    ]);

    return updated;
  });
}

export async function listDeliberationEntries(actor: AppActor, params: {
  workspaceId: string;
  parentType: string;
  parentId: string;
}) {
  await requireWorkspaceMembership({ actor, workspaceId: params.workspaceId });
  const entries = await prisma.deliberationEntry.findMany({
    where: {
      workspaceId: params.workspaceId,
      parentType: params.parentType,
      parentId: params.parentId,
    },
    include: deliberationEntryListInclude,
    orderBy: { createdAt: "asc" }
  });
  return releaseDeliberationEntries(actor, params.workspaceId, entries);
}

export async function listDeliberationEntriesForParents(actor: AppActor, params: {
  workspaceId: string;
  parentType: string;
  parentIds: string[];
}): Promise<Map<string, ListedDeliberationEntry[]>> {
  await requireWorkspaceMembership({ actor, workspaceId: params.workspaceId });
  const parentIds = Array.from(new Set(params.parentIds.filter((parentId) => parentId.length > 0)));
  const entriesByParentId = new Map<string, ListedDeliberationEntry[]>();
  for (const parentId of parentIds) {
    entriesByParentId.set(parentId, []);
  }
  if (parentIds.length === 0) {
    return entriesByParentId;
  }

  const entries = await prisma.deliberationEntry.findMany({
    where: {
      workspaceId: params.workspaceId,
      parentType: params.parentType,
      parentId: { in: parentIds },
    },
    include: deliberationEntryListInclude,
    orderBy: { createdAt: "asc" }
  });

  const released = await releaseDeliberationEntries(actor, params.workspaceId, entries);
  for (const entry of released) {
    entriesByParentId.get(entry.parentId)?.push(entry);
  }

  return entriesByParentId;
}
