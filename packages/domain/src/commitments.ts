import { randomUUID } from "node:crypto";
import type { CommitmentTurn, Prisma } from "@prisma/client";
import { getMcpOrigin, prisma, type AppActor } from "@corgtex/shared";
import { z } from "zod";
import { actionRequestSource, createAction } from "./actions";
import { requireWorkspaceMembership } from "./auth";
import { invariant } from "./errors";
import { humanMemberIdentityWhere } from "./member-identity";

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
  invariant(member, 403, "FORBIDDEN", "Membership required.");
  return member.id;
}

// Lock current identities as well as the agreement. Removal or a merge cannot
// race an acceptance and assign work to an inactive or replacement account.
async function checkParticipants(tx: Prisma.TransactionClient, workspaceId: string, ids: string[]) {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT m.id FROM "Member" m JOIN "User" u ON u.id = m."userId"
    WHERE m."workspaceId" = ${workspaceId} AND m.id = ANY(${ids}::text[])
      AND m."isActive" AND m."mergedIntoMemberId" IS NULL AND NOT u."isSupportAccount"
      AND lower(u.email) <> 'demo@jnj-demo.corgtex.app'
    ORDER BY m.id FOR SHARE OF m, u`;
  invariant(locked.length === ids.length && await tx.member.count({
    where: { workspaceId, id: { in: ids }, ...humanMemberIdentityWhere() },
  }) === ids.length, 403, "FORBIDDEN", "Both participants must be active human members.");
}

const pageSize = 50;

export async function listCommitments(actor: AppActor, workspaceId: string, page = 1) {
  invariant(Number.isSafeInteger(page) && page > 0 && Number.isSafeInteger(page * pageSize),
    400, "INVALID_INPUT", "Invalid page.");
  return prisma.$transaction(async tx => {
    const memberId = await participant(tx, actor, workspaceId);
    await checkParticipants(tx, workspaceId, [memberId]);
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
    const members = await tx.member.findMany({
      where: {
        workspaceId, isActive: true, mergedIntoMemberId: null, ...humanMemberIdentityWhere(),
        user: { isSupportAccount: false, email: { not: "demo@jnj-demo.corgtex.app", mode: "insensitive" } },
      },
      select: { id: true, user: { select: { displayName: true, email: true } } },
      orderBy: [{ user: { displayName: "asc" } }, { user: { email: "asc" } }],
    });
    return { memberId, members, items: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
  });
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
    const actorMemberId = await participant(tx, actor, workspaceId);
    // Serialize identical retries before allocating an offer ID or publishing.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${actorMemberId}), hashtext(${requestId}))`;
    const prior = await tx.commitmentTurn.findUnique({
      where: { workspaceId_actorMemberId_requestId: { workspaceId, actorMemberId, requestId } },
    });
    if (prior) {
      await checkParticipants(tx, workspaceId, [actorMemberId]);
      invariant(matches(prior, data), 409, "IDEMPOTENCY_CONFLICT", "This request was already used for other terms.");
      return summary(prior);
    }
    const proposal = await proposedTerms(tx, actorMemberId, data);
    await checkParticipants(tx, workspaceId, [proposal.ownerMemberId, proposal.partnerMemberId]);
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
