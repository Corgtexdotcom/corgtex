import { randomUUID } from "node:crypto";
import type { CommitmentTurn, Prisma } from "@prisma/client";
import { getMcpOrigin, getSupportAuthorizationContext, prisma, type AppActor } from "@corgtex/shared";
import { z } from "zod";
import { actionRequestSource, createAction } from "./actions";
import { requireWorkspaceMembership } from "./auth";
import { AppError, invariant } from "./errors";
import { indexRoster, memberRoster } from "./member-roster";
import { humanMemberIdentityWhere } from "./member-identity";
import { readWorkItemListSnapshot } from "./work-item-readable-page";

const id = z.string().trim().min(1).max(191);
const terms = z.string().trim().min(1).max(2000);
const request = { workspaceId: id, requestId: z.string().uuid() };
const response = { ...request, threadId: z.string().uuid(), expectedVersion: z.number().int().positive() };
const command = z.discriminatedUnion("kind", [
  z.strictObject({ ...request, kind: z.literal("OFFER"), partnerMemberId: id, title: z.string().trim().min(1).max(160), terms }),
  z.strictObject({ ...response, kind: z.literal("COUNTER"), terms }),
  z.strictObject({ ...response, kind: z.enum(["ACCEPT", "DECLINE", "WITHDRAW"]) }),
]);

export type CommitmentCommand = z.infer<typeof command>;
export type CommitmentSummary = Omit<CommitmentTurn, "workspaceId" | "requestId">;

async function participant(tx: Prisma.TransactionClient, actor: AppActor, workspaceId: string) {
  invariant(actor.kind === "user" && !actor.user.isSupportAccount && !getMcpOrigin(),
    403, "FORBIDDEN", "Commitments require a direct member session.");
  const member = await requireWorkspaceMembership({ actor, workspaceId, tx });
  invariant(member && member.id !== "global-operator" && !getSupportAuthorizationContext()?.origin,
    403, "FORBIDDEN", "Direct membership required.");
  return { id: member.id, userId: actor.user.id };
}

// Full support grants can create an active HUMAN admin on a named account.
// Technical access to a workspace never makes it a party to a private offer.
function eligible(workspaceId: string): Prisma.MemberWhereInput {
  return {
    workspaceId, workspace: { slug: { not: "jnj-demo" } },
    isActive: true, mergedIntoMemberId: null, ...humanMemberIdentityWhere(),
    user: {
      isSupportAccount: false, email: { not: "demo@jnj-demo.corgtex.app", mode: "insensitive" },
      workspaceSupportGrants: { none: { workspaceId } },
    },
  };
}

function directory(tx: Prisma.TransactionClient, workspaceId: string) {
  return tx.member.findMany({
    where: eligible(workspaceId),
    select: { id: true, practiceEpoch: true, user: { select: { displayName: true, email: true } } },
    orderBy: [{ user: { displayName: "asc" } }, { user: { email: "asc" } }],
  });
}

// Lock current identities as well as the agreement. Removal or a merge cannot
// race an acceptance and assign work to an inactive or replacement account.
async function checkParticipants(
  tx: Prisma.TransactionClient, workspaceId: string, viewer: { id: string; userId: string }, ids = [viewer.id],
) {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT m.id FROM "Member" m JOIN "User" u ON u.id = m."userId"
    WHERE m."workspaceId" = ${workspaceId} AND m.id = ANY(${ids}::text[])
      AND (m.id <> ${viewer.id} OR m."userId" = ${viewer.userId})
    ORDER BY m.id FOR SHARE OF m, u`;
  invariant(locked.length === ids.length && await tx.member.count({
    where: { ...eligible(workspaceId), id: { in: ids } },
  }) === ids.length, 403, "FORBIDDEN", "Active human membership is required.");
}

const pageSize = 50;

type LinkedWork = { status: "OPEN" | "IN_PROGRESS" | "COMPLETED"; assignee: string | null; hasResult: boolean };

// The accepted terms are immutable. Read the linked work in one bounded
// batch under its own access rules. Keep result text on the Action.
async function currentWork(
  actor: AppActor, workspaceId: string, items: CommitmentSummary[], roster: ReadonlyMap<string, { name: string }>,
): Promise<Map<string, LinkedWork>> {
  const ids = items.flatMap(item => item.kind === "ACCEPT" && item.actionId ? [item.actionId] : []);
  if (!ids.length) return new Map();
  return readWorkItemListSnapshot(actor, workspaceId, async release => {
    const work = new Map<string, LinkedWork>();
    const rows = await release.db.action.findMany({
      where: { workspaceId, id: { in: ids }, isPrivate: false, archivedAt: null, duplicateOfActionId: null },
    });
    for (const action of await release.admit("Action", rows)) {
      if (action.status === "DRAFT") continue;
      work.set(action.id, {
        status: action.status,
        assignee: action.assigneeMemberId ? roster.get(action.assigneeMemberId)?.name ?? null : null,
        hasResult: action.status === "COMPLETED" && Boolean(action.completedVia),
      });
    }
    return work;
  }, "Action");
}

export async function listCommitments(actor: AppActor, workspaceId: string, page = 1) {
  invariant(Number.isSafeInteger(page) && page > 0 && Number.isSafeInteger(page * pageSize),
    400, "INVALID_INPUT", "Invalid page.");
  const list = await prisma.$transaction(async tx => {
    const viewer = await participant(tx, actor, workspaceId);
    await checkParticipants(tx, workspaceId, viewer);
    const memberId = viewer.id;
    // Select latest within each thread before limiting, even for long negotiations.
    const rows = await tx.$queryRaw<CommitmentSummary[]>`
      SELECT * FROM (
        SELECT DISTINCT ON ("threadId") "threadId", version, kind, "actorMemberId",
          "ownerMemberId", "partnerMemberId", title, terms, "actionId", "createdAt"
        FROM "CommitmentTurn"
        WHERE "workspaceId" = ${workspaceId}
          AND ("ownerMemberId" = ${memberId} OR "partnerMemberId" = ${memberId})
        ORDER BY "threadId", version DESC
      ) AS latest
      ORDER BY CASE WHEN kind IN ('OFFER', 'COUNTER') THEN
        CASE WHEN "actorMemberId" <> ${memberId} THEN 0 ELSE 1 END ELSE 2 END,
        "createdAt" DESC, "threadId" DESC
      LIMIT ${pageSize + 1} OFFSET ${(page - 1) * pageSize}`;
    const members = await directory(tx, workspaceId);
    return { memberId, members, items: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
  });
  const work = await currentWork(actor, workspaceId, list.items, indexRoster(list.members));
  return { ...list, members: list.members.map(({ id, user }) => ({ id, user })), work };
}

// Resolve the stable link directly, independently of sorting and pagination in
// the inbox. A missing thread and a thread belonging to other peers look alike.
export async function getCommitmentThread(actor: AppActor, workspaceId: string, threadId: string) {
  invariant(z.string().uuid().safeParse(threadId).success, 404, "NOT_FOUND", "Offer unavailable.");
  const { roster, ...detail } = await prisma.$transaction(async tx => {
    const viewer = await participant(tx, actor, workspaceId);
    await checkParticipants(tx, workspaceId, viewer);
    const memberId = viewer.id;
    const history = await tx.commitmentTurn.findMany({
      where: { workspaceId, threadId, OR: [{ ownerMemberId: memberId }, { partnerMemberId: memberId }] },
      select: {
        threadId: true, version: true, kind: true, actorMemberId: true, ownerMemberId: true,
        partnerMemberId: true, title: true, terms: true, actionId: true, createdAt: true,
      },
      orderBy: { version: "asc" },
    });
    const current = history.at(-1);
    invariant(current, 404, "NOT_FOUND", "Offer unavailable.");
    // Use workspace-wide labels even when only one of two namesakes is a
    // participant. Return just the parties, without their directory emails.
    const roster = await memberRoster(tx, eligible(workspaceId));
    const members = [current.ownerMemberId, current.partnerMemberId].flatMap(id => {
      const person = roster.get(id);
      return person ? [{ id, user: { displayName: person.name, email: null } }] : [];
    });
    return { memberId, members, current, history, roster };
  }, { isolationLevel: "RepeatableRead" });
  return { ...detail, work: await currentWork(actor, workspaceId, [detail.current], roster) };
}

// Reading a published Action does not grant access to its private negotiation.
export async function getActionCommitmentThreadId(actor: AppActor, workspaceId: string, actionId: string) {
  try {
    return await prisma.$transaction(async tx => {
      const viewer = await participant(tx, actor, workspaceId);
      await checkParticipants(tx, workspaceId, viewer);
      const turn = await tx.commitmentTurn.findFirst({
        where: { workspaceId, actionId, kind: "ACCEPT", OR: [{ ownerMemberId: viewer.id }, { partnerMemberId: viewer.id }] },
        select: { threadId: true },
      });
      return turn?.threadId ?? null;
    });
  } catch (error) {
    if (error instanceof AppError && error.status === 403) return null;
    throw error;
  }
}

function matches(turn: CommitmentTurn, input: CommitmentCommand) {
  if (turn.kind !== input.kind) return false;
  if (input.kind === "OFFER") {
    return turn.partnerMemberId === input.partnerMemberId && turn.title === input.title && turn.terms === input.terms;
  }
  return turn.threadId === input.threadId && turn.version === input.expectedVersion + 1
    && (input.kind !== "COUNTER" || turn.terms === input.terms);
}

async function proposedTerms(
  tx: Prisma.TransactionClient, memberId: string, input: CommitmentCommand,
) {
  if (input.kind === "OFFER") {
    invariant(input.partnerMemberId !== memberId, 400, "INVALID_INPUT", "Choose another member.");
    return { threadId: randomUUID(), version: 1, ownerMemberId: memberId,
      partnerMemberId: input.partnerMemberId, title: input.title, terms: input.terms };
  }
  const { workspaceId, threadId } = input;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('commitment_thread'), hashtext(${threadId}))`;
  const previous = await tx.commitmentTurn.findFirst({
    where: { workspaceId, threadId, OR: [{ ownerMemberId: memberId }, { partnerMemberId: memberId }] },
    orderBy: { version: "desc" },
  });
  invariant(previous, 404, "NOT_FOUND", "Offer unavailable.");
  invariant(previous.version === input.expectedVersion && (previous.kind === "OFFER" || previous.kind === "COUNTER"),
    409, "VERSION_CONFLICT", "This offer changed. Review the latest terms.");
  invariant((input.kind === "WITHDRAW") === (previous.actorMemberId === memberId),
    403, "FORBIDDEN", "Only the other participant can respond. Only the sender can withdraw.");
  return {
    threadId, version: previous.version + 1, ownerMemberId: previous.ownerMemberId,
    partnerMemberId: previous.partnerMemberId, title: previous.title,
    terms: input.kind === "COUNTER" ? input.terms : previous.terms,
  };
}

export async function submitCommitment(actor: AppActor, input: CommitmentCommand): Promise<CommitmentSummary> {
  const parsed = command.safeParse(input);
  invariant(parsed.success, 400, "INVALID_INPUT", "Check the offer details and version.");
  const data = parsed.data;
  const { workspaceId, requestId, kind } = data;
  return prisma.$transaction(async tx => {
    const viewer = await participant(tx, actor, workspaceId);
    const actorMemberId = viewer.id;
    // Serialize identical retries before allocating an offer ID or publishing.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${actorMemberId}), hashtext(${requestId}))`;
    const prior = await tx.commitmentTurn.findUnique({
      where: { workspaceId_actorMemberId_requestId: { workspaceId, actorMemberId, requestId } },
    });
    if (prior) {
      await checkParticipants(tx, workspaceId, viewer);
      invariant(matches(prior, data), 409, "IDEMPOTENCY_CONFLICT", "This request was already used for other terms.");
      return summary(prior);
    }
    const proposal = await proposedTerms(tx, actorMemberId, data);
    // Closing a pending offer adds no terms or work. The latest sender may
    // withdraw and the recipient may decline even if the peer is unavailable.
    // The thread lock and version check above still serialize either against acceptance.
    const closing = kind === "WITHDRAW" || kind === "DECLINE";
    await checkParticipants(tx, workspaceId, viewer,
      closing ? [actorMemberId] : [proposal.ownerMemberId, proposal.partnerMemberId]);
    // Only the mutually confirmed text becomes workspace-visible. Existing
    // Actions stay untouched. Creation, its outbox events and acceptance commit together.
    const action = kind === "ACCEPT" ? await createAction(actor, {
      workspaceId, title: proposal.title, bodyMd: proposal.terms,
      assigneeMemberId: proposal.ownerMemberId, isPrivate: false, _tx: tx,
      source: actionRequestSource("WEB_REQUEST", "commitment:" + proposal.threadId, requestId),
    }) : null;
    return summary(await tx.commitmentTurn.create({
      data: { ...proposal, actorMemberId, workspaceId, requestId, kind, actionId: action?.id },
    }));
  });
}

function summary(turn: CommitmentTurn): CommitmentSummary {
  const { threadId, version, kind, actorMemberId, ownerMemberId, partnerMemberId, title, terms, actionId, createdAt } = turn;
  return { threadId, version, kind, actorMemberId, ownerMemberId, partnerMemberId, title, terms, actionId, createdAt };
}
