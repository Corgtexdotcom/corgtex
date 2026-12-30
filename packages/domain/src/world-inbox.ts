import { prisma, type AppActor } from "@corgtex/shared";
import { Prisma, type Action, type WorldInboxEvent } from "@prisma/client";
import { z } from "zod";
import { requireTaskSourceRevisions, updateAction } from "./actions";
import { captureReadableDigestInputs } from "./digest-lineage";
import { AppError, invariant } from "./errors";
import { taggedMemberName } from "./member-roster";
import { gatherModuleAccessContext } from "./module-access";
import { getModuleByKey, resolveModuleAccess } from "./modules";
import { practiceMemberWhere } from "./practices";
import { isRoleAssignmentActive } from "./role-assignment-activity";
import { readableArtifactIds } from "./source-lineage";
import { readWorkItemListSnapshot, type WorkItemReadRelease } from "./work-item-readable-page";
import { acquireWorkItemAdvisoryLock } from "./work-item-versions";
import { readWorldDirectory, requireWorldAccess, worldEnabledForWorkspace } from "./world-directory";

type Tx = Prisma.TransactionClient;
const id = z.string().trim().min(1).max(191).regex(/^[^\0]+$/);
const uuid = z.string().uuid();
const revision = z.string().regex(/^[a-f0-9]{64}$/).optional();
const body = z.string().trim().max(2000).regex(/^[^\0]*$/);
const viaRole = z.strictObject({ circleId: id, roleId: id }).optional();
const command = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("CHAT"), requestId: uuid, recipientId: id, viaRole, body: body.min(1) }),
  z.strictObject({
    kind: z.literal("OFFER"), requestId: uuid, recipientId: id, viaRole, body, actionId: id,
    expectedVersion: z.number().int().positive(), expectedUpdatedAt: z.iso.datetime().transform(s => new Date(s).toISOString()),
  }),
  z.strictObject({ kind: z.literal("ACCEPT"), requestId: uuid, offerId: uuid,
    expectedBatchRevision: revision, expectedPracticeRevision: revision, expectedProposalRevision: revision }),
  z.strictObject({ kind: z.enum(["DECLINE", "WITHDRAW"]), requestId: uuid, offerId: uuid }),
]);
const optionsSchema = z.strictObject({ peerId: id.optional(), before: uuid.optional() });

export type WorldInboxCommand = z.infer<typeof command>;
export type WorldInboxItem = {
  id: string;
  senderId: string;
  recipientId: string;
  kind: WorldInboxCommand["kind"];
  body: string;
  acceptedNote?: { body: string; createdAt: string };
  taskEdited?: true;
  offerId: string | null;
  actionId: string | null;
  actionTitle: string | null;
  actionDue: string | null;
  actionStatus: Action["status"] | null;
  actionUpdatedAt: string | null;
  actionVersion?: number;
  status: "pending" | "stale" | "accepted" | "declined" | "withdrawn" | null;
  createdAt: string;
};

async function participants(db: Tx, workspaceId: string, ids: string[]) {
  return db.member.findMany({
    where: {
      ...practiceMemberWhere(workspaceId), id: { in: ids },
      workspace: { slug: { not: "jnj-demo" } }, AND: [{ user: { globalRole: "USER" } }],
    },
    select: {
      id: true, role: true, practiceEpoch: true,
      user: { select: { id: true, email: true, displayName: true, globalRole: true } },
    },
  });
}
type Participant = Awaited<ReturnType<typeof participants>>[number];

async function requireModules(db: Tx, workspaceId: string, member: Participant) {
  const context = await gatherModuleAccessContext({ workspaceId, db, memberId: member.id, role: member.role });
  for (const key of ["actions", "members"]) {
    const manifest = getModuleByKey(key);
    invariant(manifest && resolveModuleAccess(context, manifest) !== "none",
      403, "FORBIDDEN", "Member conversations are unavailable.");
  }
}

async function requireViewer(db: Tx, actor: AppActor, workspaceId: string) {
  const { memberId, userId, practiceEpoch, access } = await requireWorldAccess(db, actor, workspaceId);
  invariant(access.members !== "none" && access.actions !== "none", 403, "FORBIDDEN", "Conversations are unavailable.");
  return { id: memberId, userId, practiceEpoch, canSeeRoles: access.roles !== "none" && access.circles !== "none" };
}

// A role is a precondition on a new message, never its address. Lock just this
// assignment and its parents through insert. Existing correspondence stays personal.
async function stillHoldsRole(tx: Tx, actor: AppActor, workspaceId: string, peer: Participant,
  { circleId, roleId }: NonNullable<z.infer<typeof viaRole>>) {
  const rows = await tx.$queryRaw<{ id: string; expiresAt: Date | null }[]>`
    SELECT a.id, a."expiresAt" FROM "RoleAssignment" a
    JOIN "Role" r ON r.id = a."roleId"
    JOIN "Circle" c ON c.id = r."circleId"
    WHERE c."workspaceId" = ${workspaceId} AND c.id = ${circleId} AND c."archivedAt" IS NULL
      AND r.id = ${roleId} AND r."archivedAt" IS NULL AND a."memberId" = ${peer.id}
    FOR SHARE OF a, r, c`;
  if (!rows.length) return false;
  const { records } = await captureReadableDigestInputs({
    db: tx, actor, workspaceId, kind: "RoleAssignment", records: rows,
    additionalInputs: () => [
      { kind: "Circle", id: circleId }, { kind: "Role", id: roleId },
      { kind: "Member", id: peer.id }, { kind: "User", id: peer.user.id },
    ],
  });
  return records.length === 1 && isRoleAssignmentActive(records[0]);
}

function matchesRequest(row: WorldInboxEvent, data: WorldInboxCommand) {
  if (row.kind !== data.kind) return false;
  if (!("recipientId" in data)) return row.offerId === data.offerId;
  return row.recipientId === data.recipientId && row.body === data.body && (data.kind === "CHAT" ||
    (row.actionId === data.actionId && row.actionVersion === data.expectedVersion
      && row.actionUpdatedAt?.toISOString() === data.expectedUpdatedAt));
}

function matchesOffer(action: Action, terms: Pick<WorldInboxEvent, "senderId" | "actionVersion" | "actionUpdatedAt">) {
  return (action.status === "OPEN" || action.status === "IN_PROGRESS") && action.assigneeMemberId === terms.senderId
    && action.version === terms.actionVersion && action.updatedAt.getTime() === terms.actionUpdatedAt?.getTime();
}

async function openOffer(tx: Tx, workspaceId: string, memberId: string, data: Extract<WorldInboxCommand, { offerId: string }>) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('world_inbox_offer'), hashtext(${data.offerId}))`;
  const offer = await tx.worldInboxEvent.findFirst({
    where: {
      workspaceId, id: data.offerId, kind: "OFFER",
      ...(data.kind === "WITHDRAW" ? { senderId: memberId } : { recipientId: memberId }),
    },
  });
  invariant(offer?.actionId, 404, "NOT_FOUND", "Offer not found.");
  const closed = await tx.worldInboxEvent.findUnique({
    where: { workspaceId_offerId: { workspaceId, offerId: offer.id } }, select: { id: true },
  });
  invariant(!closed, 409, "OFFER_CLOSED", "This offer has already been resolved.");
  return offer;
}

export async function commandWorldInbox(actor: AppActor, workspaceId: string, input: unknown) {
  const parsed = command.safeParse(input);
  invariant(parsed.success, 400, "INVALID_INPUT", "Invalid conversation request.");
  const data = parsed.data;
  return prisma.$transaction(async tx => {
    const viewer = await requireViewer(tx, actor, workspaceId);
    const key = { workspaceId, senderId: viewer.id, requestId: data.requestId };
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${viewer.id}), hashtext(${data.requestId}))`;
    const previous = await tx.worldInboxEvent.findUnique({ where: { workspaceId_senderId_requestId: key } });
    if (previous) {
      invariant(previous.senderEpoch === viewer.practiceEpoch && matchesRequest(previous, data),
        409, "IDEMPOTENCY_CONFLICT", "This request has already been used.");
      return { id: previous.id };
    }

    const offer = "offerId" in data ? await openOffer(tx, workspaceId, viewer.id, data) : null;
    const peerId = "recipientId" in data ? data.recipientId : data.kind === "WITHDRAW" ? offer?.recipientId : offer?.senderId;
    invariant(peerId && peerId !== viewer.id, 400, "INVALID_INPUT", "Choose a colleague.");
    const actionId = data.kind === "OFFER" ? data.actionId : offer?.actionId ?? null;
    // Shared work item order: version lock, action row (also covers checklist changes), then seats.
    if (actionId && (data.kind === "OFFER" || data.kind === "ACCEPT")) {
      await acquireWorkItemAdvisoryLock(tx, "Action", actionId);
      await tx.$queryRaw`SELECT id FROM "Action" WHERE id = ${actionId} AND "workspaceId" = ${workspaceId} FOR UPDATE`;
    }
    const ids = [viewer.id, peerId];
    await tx.$queryRaw`SELECT m.id FROM "Member" m JOIN "User" u ON u.id = m."userId"
      WHERE m."workspaceId" = ${workspaceId} AND m.id = ANY(${ids}::text[]) ORDER BY m.id FOR SHARE OF m, u`;
    const members = await participants(tx, workspaceId, ids);
    const me = members.find(m => m.id === viewer.id && m.user.id === viewer.userId);
    const peer = members.find(m => m.id === peerId);
    invariant(me && me.practiceEpoch === viewer.practiceEpoch, 403, "FORBIDDEN", "Membership changed.");
    invariant(peer, 404, "NOT_FOUND", "Colleague not found.");
    await requireModules(tx, workspaceId, peer);
    if (offer) {
      invariant(members.some(m => m.id === offer.senderId && m.practiceEpoch === offer.senderEpoch)
        && members.some(m => m.id === offer.recipientId && m.practiceEpoch === offer.recipientEpoch),
      409, "OFFER_STALE", "Membership changed. Ask for a new offer.");
    }

    const actionVersion = data.kind === "OFFER" ? data.expectedVersion : offer?.actionVersion ?? null;
    const actionUpdatedAt = data.kind === "OFFER" ? new Date(data.expectedUpdatedAt) : offer?.actionUpdatedAt ?? null;
    if (data.kind === "OFFER" || data.kind === "ACCEPT") {
      invariant(actionId && actionVersion && actionUpdatedAt, 409, "OFFER_STALE", "Action unavailable.");
      const action = await tx.action.findFirst({
        where: { workspaceId, id: actionId, isPrivate: false, archivedAt: null, duplicateOfActionId: null },
      });
      invariant(action && (await readableArtifactIds(actor, workspaceId, "Action", [action], tx)).has(actionId)
        && (await readableArtifactIds({ kind: "user", user: peer.user }, workspaceId, "Action", [action], tx)).has(actionId),
      404, offer ? "HANDOFF_TASK_UNAVAILABLE" : "NOT_FOUND", "Shared action unavailable.");
      invariant(matchesOffer(action, { senderId: offer?.senderId ?? me.id, actionVersion, actionUpdatedAt }),
        409, "VERSION_CONFLICT", "Work changed. Refresh and make a new offer.");
      if (data.kind === "OFFER") {
        // The action lock serializes separate send requests for the same revision.
        // Prisma binds Dates as timestamptz. The revision column stores UTC without a zone.
        const open = await tx.$queryRaw<{ id: string }[]>`SELECT e.id FROM "WorldInboxEvent" e
          WHERE e."workspaceId" = ${workspaceId} AND e.kind = 'OFFER'
            AND e."senderId" = ${me.id} AND e."senderEpoch" = ${me.practiceEpoch}
            AND e."recipientId" = ${peer.id} AND e."recipientEpoch" = ${peer.practiceEpoch}
            AND e."actionId" = ${actionId} AND e."actionVersion" = ${actionVersion}
            AND e."actionUpdatedAt" = (${actionUpdatedAt}::timestamptz AT TIME ZONE 'UTC')
            AND NOT EXISTS (SELECT 1 FROM "WorldInboxEvent" c WHERE c."workspaceId" = e."workspaceId" AND c."offerId" = e.id)
          LIMIT 1`;
        invariant(!open.length, 409, "OFFER_PENDING", "This colleague already has your offer.");
      } else {
        await requireTaskSourceRevisions(tx, actor, action, me, {
          batchRevision: data.expectedBatchRevision,
          practiceRevision: data.expectedPracticeRevision,
          proposalRevision: data.expectedProposalRevision,
        });
        // Keep the canonical writer's authorization, lineage, history, audit and outbox in this transaction.
        await updateAction(actor, { workspaceId, actionId, expectedVersion: actionVersion, assigneeMemberId: me.id, _tx: tx });
      }
    }
    if ("viaRole" in data && data.viaRole) {
      invariant(viewer.canSeeRoles && await stillHoldsRole(tx, actor, workspaceId, peer, data.viaRole),
        409, "ROLE_CHANGED", "The role changed. Check who holds it before sending.");
    }
    return tx.worldInboxEvent.create({
      data: {
        ...key, senderEpoch: me.practiceEpoch, recipientId: peer.id, recipientEpoch: peer.practiceEpoch,
        kind: data.kind, offerId: offer?.id, actionId, actionVersion, actionUpdatedAt, body: "body" in data ? data.body : "",
      },
      select: { id: true },
    });
  });
}

const pageSize = 100;
type Row = WorldInboxEvent & { closing: string | null; offerBody?: string | null; offeredAt?: Date | null };

// Match the original participants and offered revision, not the current assignee.
const matchingOffer = Prisma.sql`
  o.id = e."offerId" AND o."workspaceId" = e."workspaceId" AND o.kind = 'OFFER'
  AND o."senderId" = e."recipientId" AND o."recipientId" = e."senderId"
  AND o."senderEpoch" = e."recipientEpoch" AND o."recipientEpoch" = e."senderEpoch"
  AND o."actionId" = e."actionId" AND o."actionVersion" = e."actionVersion" AND o."actionUpdatedAt" = e."actionUpdatedAt"`;

// Signal and timeline must agree when either participant leaves or rejoins.
const currentParticipants = Prisma.sql`
  FROM "WorldInboxEvent" e
  JOIN "Member" s ON s.id = e."senderId" AND s."workspaceId" = e."workspaceId" AND s."isActive" AND s."practiceEpoch" = e."senderEpoch"
  JOIN "Member" r ON r.id = e."recipientId" AND r."workspaceId" = e."workspaceId" AND r."isActive" AND r."practiceEpoch" = e."recipientEpoch"`;

type Handoff = { offerId: string; offeredAt: Date; offeredVersion: number; actionId: string; version: number };

// The assignment itself advances the task once. Checklist edits only touch
// updatedAt, as do progress changes. Check the instruction events for the
// remaining admitted notes in one query, without returning any checklist text.
async function editedHandoffs(db: Tx, workspaceId: string, notes: Handoff[]) {
  const changed = new Set<string>();
  const check: Handoff[] = [];
  for (const note of notes) {
    if (note.version > note.offeredVersion + 1) changed.add(note.offerId);
    else check.push(note);
  }
  if (!check.length) return changed;
  // Acceptance requires the offer's exact version AND timestamp. Any intervening
  // checklist mutation would have made the offer ineligible for acceptance.
  const edits = await db.auditLog.groupBy({
    by: ["entityId"], _max: { createdAt: true },
    where: {
      workspaceId, entityType: "Action", entityId: { in: [...new Set(check.map(n => n.actionId))] },
      createdAt: { gt: new Date(Math.min(...check.map(n => n.offeredAt.getTime()))) },
      OR: [
        { action: { in: ["action.checklist_item.created", "action.checklist_item.deleted"] } },
        { action: "action.checklist_item.updated", meta: { path: ["fields"], array_contains: ["title"] } },
      ],
    },
  });
  const latest = new Map(edits.map(e => [e.entityId, e._max.createdAt]));
  for (const note of check) {
    const at = latest.get(note.actionId);
    if (at && at > note.offeredAt) changed.add(note.offerId);
  }
  return changed;
}

// ACCEPT records the pre-transfer version, just like the assignment change.
// Editing the instructions can advance the task, but assigning it away and
// back must never revive an earlier handoff (even if the new note is empty).
async function assignedOffer(db: Tx, workspaceId: string, actionId: string, memberId: string, includeBody: boolean) {
  const [offer] = await db.$queryRaw<{
    authorId: string; authorEpoch: number; viewerEpoch: number; body: string | null;
    offerId: string; offeredVersion: number; version: number; createdAt: Date; updatedAt: Date;
  }[]>`
    SELECT o."senderId" AS "authorId", o."senderEpoch" AS "authorEpoch", o."recipientEpoch" AS "viewerEpoch",
      a.version, a."updatedAt", o.id AS "offerId", o."actionVersion" AS "offeredVersion", o."createdAt", ${includeBody ? Prisma.sql`o.body` : Prisma.sql`NULL`} AS body
    ${currentParticipants}
    JOIN "WorldInboxEvent" o ON ${matchingOffer}
    JOIN "Action" a ON a.id = e."actionId" AND a."workspaceId" = e."workspaceId" AND a."assigneeMemberId" = e."senderId"
    WHERE e."workspaceId" = ${workspaceId} AND e."senderId" = ${memberId} AND e."actionId" = ${actionId}
      AND a.status IN ('OPEN', 'IN_PROGRESS') AND a."archivedAt" IS NULL AND a."duplicateOfActionId" IS NULL AND NOT a."isPrivate"
      AND e.kind = 'ACCEPT' AND o.body <> ''
      AND e."actionVersion" = (
        SELECT version FROM "WorkItemVersion"
        WHERE "workspaceId" = ${workspaceId} AND "entityType" = 'Action' AND "entityId" = ${actionId}
          AND 'assigneeMemberId' = ANY("changedFields")
        ORDER BY version DESC LIMIT 1
      )
    LIMIT 1`;
  return offer;
}

// Only advertise a private note on the recipient's already admitted detail.
// No conversation identifiers, sender or message enter task previews or drafts.
export async function hasAssignmentNote(actor: AppActor, workspaceId: string, actionId: string, memberId: string) {
  const offer = await assignedOffer(prisma, workspaceId, actionId, memberId, false);
  if (!offer) return false;
  try {
    const viewer = await requireViewer(prisma, actor, workspaceId);
    return viewer.id === memberId && viewer.practiceEpoch === offer.viewerEpoch
      && (await participants(prisma, workspaceId, [offer.authorId])).some(p => p.practiceEpoch === offer.authorEpoch);
  } catch (error) {
    if (error instanceof AppError && [403, 404].includes(error.status)) return false;
    throw error;
  }
}

export async function readAssignmentNote(actor: AppActor, workspaceId: string, actionId: string) {
  invariant(id.safeParse(actionId).success, 400, "INVALID_INPUT", "Invalid task.");
  const viewer = await requireViewer(prisma, actor, workspaceId);
  const offer = await assignedOffer(prisma, workspaceId, actionId, viewer.id, true);
  if (!offer?.body || offer.viewerEpoch !== viewer.practiceEpoch) return null;

  // Use the conversation's directory projection to admit both profiles and
  // the active task together, without loading unrelated members or chat.
  const ids = [viewer.id, offer.authorId];
  const directory = await readWorldDirectory(actor, workspaceId, { participants: ids, actionId });
  const task = directory.actions.find(a => a.id === actionId && a.assigneeId === viewer.id);
  const author = directory.people.find(p => p.id === offer.authorId);
  if (!task || task.version !== offer.version || task.updatedAt !== offer.updatedAt.toISOString()
    || !author || directory.viewer.id !== viewer.id) return null;
  const edited = await editedHandoffs(prisma, workspaceId, [{ actionId, offerId: offer.offerId, offeredAt: offer.createdAt,
    version: task.version, offeredVersion: offer.offeredVersion }]);
  const seats = await participants(prisma, workspaceId, ids);
  if (!seats.some(p => p.id === viewer.id && p.practiceEpoch === offer.viewerEpoch)
    || !seats.some(p => p.id === offer.authorId && p.practiceEpoch === offer.authorEpoch)) return null;
  // A two-person roster does not know about namesakes in other conversations.
  const tag = taggedMemberName(author.id, null);
  return {
    actionId, version: task.version, updatedAt: task.updatedAt,
    author: author.name.endsWith(tag) ? author.name : `${author.name} ${tag}`,
    body: offer.body, createdAt: offer.createdAt.toISOString(),
    taskEdited: edited.has(offer.offerId),
  };
}

// A newer message in another thread can mask the disappearance of the open
// conversation. Check one already-displayed event by primary key in the same
// snapshot, without loading message bodies or projecting the directory.
export async function readInboxSignal(workspaceId: string, viewerId: string, watch?: string) {
  invariant(watch === undefined || uuid.safeParse(watch).success, 400, "INVALID_INPUT", "Invalid conversation event.");
  const [latest] = await prisma.$queryRaw<{ id: string; kind: string; watchActive: boolean }[]>`
    WITH visible AS NOT MATERIALIZED (
      SELECT e.id, e.kind, e."createdAt", e."senderId", e."recipientId" ${currentParticipants}
      WHERE e."workspaceId" = ${workspaceId}
    ), latest AS (
      (SELECT * FROM visible WHERE "senderId" = ${viewerId} ORDER BY "createdAt" DESC, id DESC LIMIT 1)
      UNION ALL
      (SELECT * FROM visible WHERE "recipientId" = ${viewerId} ORDER BY "createdAt" DESC, id DESC LIMIT 1)
    )
    SELECT id, kind, EXISTS (
      SELECT 1 FROM visible WHERE id = ${watch ?? null} AND ("senderId" = ${viewerId} OR "recipientId" = ${viewerId})
    ) AS "watchActive"
    FROM latest ORDER BY "createdAt" DESC, id DESC LIMIT 1`;
  return { event: latest?.id ?? null, chat: latest?.kind === "CHAT", watchExpired: !!watch && !latest?.watchActive };
}

// Keep unresolved handoffs discoverable even in a busy conversation. The history
// cursor refers only to the regular page, so pinned offers cannot skip messages.
async function timeline(db: Tx, workspaceId: string, viewerId: string, options: z.infer<typeof optionsSchema>,
  mode: "history" | "pinned" | "incoming") {
  const { peerId, before } = options;
  const pinned = mode !== "history";
  // Prioritize decisions for the viewer over offers they sent. Restore
  // chronology within that bounded selection before merging with history.
  const selection = Prisma.sql`
    SELECT e.*, c.kind AS closing ${currentParticipants}
    LEFT JOIN "WorldInboxEvent" c ON c."workspaceId" = e."workspaceId" AND c."offerId" = e.id
    ${pinned ? Prisma.sql`JOIN "Action" a ON a.id = e."actionId" AND a."workspaceId" = e."workspaceId"
      AND a.version = e."actionVersion" AND a."updatedAt" = e."actionUpdatedAt" AND a."assigneeMemberId" = e."senderId"
      AND a.status IN ('OPEN','IN_PROGRESS') AND NOT a."isPrivate" AND a."archivedAt" IS NULL AND a."duplicateOfActionId" IS NULL` : Prisma.empty}
    WHERE e."workspaceId" = ${workspaceId} AND (${mode === "incoming" ? Prisma.empty : Prisma.sql`e."senderId" = ${viewerId} OR`} e."recipientId" = ${viewerId})
      ${peerId ? Prisma.sql`AND (e."senderId" = ${peerId} OR e."recipientId" = ${peerId})` : Prisma.empty}
      ${pinned ? Prisma.sql`AND e.kind = 'OFFER' AND c.id IS NULL` : Prisma.empty}
      ${before ? Prisma.sql`AND (e."createdAt", e.id) < (SELECT "createdAt", id FROM "WorldInboxEvent"
        WHERE id = ${before} AND "workspaceId" = ${workspaceId} AND ("senderId" = ${viewerId} OR "recipientId" = ${viewerId}))` : Prisma.empty}
    ORDER BY ${mode === "pinned" ? Prisma.sql`(e."recipientId" = ${viewerId}) DESC,` : Prisma.empty}
      e."createdAt" DESC, e.id DESC LIMIT ${pinned ? pageSize : pageSize + 1}`;
  // An acceptance can outlive the page containing its offer. Join only after
  // paging so the original note doesn't alter the history cursor or pin count.
  if (mode === "history") return db.$queryRaw<Row[]>`
    SELECT e.*, o.body AS "offerBody", o."createdAt" AS "offeredAt"
    FROM (${selection}) e
    LEFT JOIN "WorldInboxEvent" o ON e.kind = 'ACCEPT' AND ${matchingOffer}
    ORDER BY e."createdAt" DESC, e.id DESC`;
  return db.$queryRaw<Row[]>(mode === "pinned"
    ? Prisma.sql`SELECT * FROM (${selection}) pins ORDER BY "createdAt" DESC, id DESC` : selection);
}

function handoffNotes(rows: Row[], actions: Map<string, Action>): Handoff[] {
  return rows.flatMap(row => {
    const action = row.actionId && actions.get(row.actionId);
    if (!action || row.actionVersion === null) return [];
    const task = { actionId: action.id, version: action.version, offeredVersion: row.actionVersion };
    if (row.kind === "OFFER" && row.closing === "ACCEPT" && row.body) {
      return [{ ...task, offerId: row.id, offeredAt: row.createdAt }];
    }
    return row.kind === "ACCEPT" && row.offerId && row.offerBody && row.offeredAt
      ? [{ ...task, offerId: row.offerId, offeredAt: row.offeredAt }] : [];
  });
}

function project(row: Row, action: Action | undefined, edited: Set<string>): WorldInboxItem {
  const { id, senderId, recipientId, kind, offerId, createdAt } = row;
  invariant(kind === "CHAT" || kind === "OFFER" || kind === "ACCEPT" || kind === "DECLINE" || kind === "WITHDRAW",
    409, "INVALID_STATE", "Conversation changed.");
  const status = kind !== "OFFER" ? null : row.closing === "ACCEPT" ? "accepted" : row.closing === "DECLINE" ? "declined"
    : row.closing === "WITHDRAW" ? "withdrawn" : action && matchesOffer(action, row) ? "pending" : "stale";
  return {
    id, senderId, recipientId, kind, offerId, createdAt: createdAt.toISOString(), status,
    ...(edited.has(offerId ?? id) && { taskEdited: true }),
    ...(kind === "ACCEPT" && action && row.offerBody && row.offeredAt && {
      acceptedNote: { body: row.offerBody, createdAt: row.offeredAt.toISOString() },
    }),
    body: kind === "CHAT" || action ? row.body : "", actionId: action?.id ?? null, actionTitle: action?.title ?? null,
    // The decision is historical. The date and status belong to the currently
    // admitted task, even when it is no longer in the open-work directory.
    actionDue: action?.dueAt?.toISOString() ?? null,
    actionStatus: action?.status ?? null, actionUpdatedAt: action?.updatedAt.toISOString() ?? null,
    ...(status === "pending" && action && { actionVersion: action.version }),
  };
}

export async function readWorldInbox(actor: AppActor, workspaceId: string, filters: { peerId?: string; before?: string } = {}) {
  const parsed = optionsSchema.safeParse(filters);
  invariant(parsed.success, 400, "INVALID_INPUT", "Invalid conversation filters.");
  const options = parsed.data;
  const { member, items, nextBefore } = await readWorkItemListSnapshot(actor, workspaceId, async release => {
    const db = release.db;
    const member = await requireViewer(db, actor, workspaceId);
    invariant(options.peerId !== member.id, 400, "INVALID_INPUT", "Choose a colleague.");
    const history = await timeline(db, workspaceId, member.id, options, "history");
    const nextBefore = history.length > pageSize ? history[pageSize - 1].id : null;
    const pinned = nextBefore && !options.before ? await timeline(db, workspaceId, member.id, options, "pinned") : [];
    const rows = Array.from(new Map([...history.slice(0, pageSize), ...pinned].map(row => [row.id, row])).values());
    if (!rows.length) return { member, items: [], nextBefore };
    const { visible, actions } = await admitInboxRows(release, workspaceId, rows);
    const edited = await editedHandoffs(db, workspaceId, handoffNotes(visible, actions));
    const items = visible.reverse().map(row => project(row, row.actionId ? actions.get(row.actionId) : undefined, edited));
    return { member, items, nextBefore };
  }, "Action");
  const latest = await requireViewer(prisma, actor, workspaceId);
  invariant(latest.id === member.id && latest.practiceEpoch === member.practiceEpoch, 409, "SOURCE_CHANGED", "Membership changed.");
  return { items, hasMore: nextBefore !== null, nextBefore };
}

async function admitInboxRows<T extends Pick<WorldInboxEvent, "senderId" | "recipientId" | "actionId">>(
  release: WorkItemReadRelease, workspaceId: string, rows: T[],
) {
  const db = release.db;
  const people = await participants(db, workspaceId, [...new Set(rows.flatMap(r => [r.senderId, r.recipientId]))]);
  const active = new Set(people.map(p => p.id));
  const visible = rows.filter(r => active.has(r.senderId) && active.has(r.recipientId));
  const actionIds = [...new Set(visible.flatMap(r => r.actionId ? [r.actionId] : []))];
  const actions = new Map<string, Action>();
  for (let offset = 0; offset < actionIds.length; offset += pageSize) {
    const page = await db.action.findMany({
      where: { workspaceId, id: { in: actionIds.slice(offset, offset + pageSize) }, isPrivate: false,
        archivedAt: null, duplicateOfActionId: null },
    });
    for (const action of await release.admit("Action", page)) actions.set(action.id, action);
  }
  return { visible, actions };
}

type Answer = Pick<WorldInboxEvent, "senderId" | "senderEpoch" | "recipientId" | "recipientEpoch" | "createdAt"> & {
  kind: "ACCEPT" | "DECLINE"; actionId: string;
};

// Search the participant's decisions independently of the latest chat page.
// The reply identifies the offered revision, not the task's present owner.
function recentAnswers(db: Tx, workspaceId: string, memberId: string) {
  return db.$queryRaw<Answer[]>`
    SELECT e.kind, e."senderId", e."senderEpoch", e."recipientId", e."recipientEpoch", e."actionId", e."createdAt"
    ${currentParticipants}
    JOIN "WorldInboxEvent" o ON ${matchingOffer}
    WHERE e."workspaceId" = ${workspaceId} AND (e."senderId" = ${memberId} OR e."recipientId" = ${memberId})
      AND e.kind IN ('ACCEPT','DECLINE')
    ORDER BY e."createdAt" DESC, e.id DESC LIMIT 6`;
}

export async function readMemberHandoffs(actor: AppActor, workspaceId: string, memberId: string) {
  if (!worldEnabledForWorkspace(workspaceId)) return null;
  try {
    const results = await readWorkItemListSnapshot(actor, workspaceId, async release => {
      const viewer = await requireViewer(release.db, actor, workspaceId);
      if (viewer.id !== memberId) return null;
      const pending = await timeline(release.db, workspaceId, memberId, {}, "incoming");
      const answers = await recentAnswers(release.db, workspaceId, memberId);
      if (!pending.length && !answers.length) return null;
      const { visible, actions } = await admitInboxRows(release, workspaceId, [...pending, ...answers]);
      return visible.flatMap(row => {
        const action = row.actionId && actions.get(row.actionId);
        if (!action || action.status === "DRAFT") return [];
        const mine = row.senderId === memberId;
        return [{
          peerId: mine ? row.recipientId : row.senderId, peerEpoch: mine ? row.recipientEpoch : row.senderEpoch,
          viewerEpoch: viewer.practiceEpoch, answeredByMe: mine, kind: row.kind, at: row.createdAt.toISOString(),
          actionId: action.id, title: action.title, status: action.status, due: action.dueAt?.toISOString() ?? null,
          ownerId: action.assigneeMemberId,
        }];
      });
    }, "Action");
    if (!results?.length) return null;
    const ids = new Set([memberId]);
    for (const item of results) {
      ids.add(item.peerId);
      if (item.ownerId) ids.add(item.ownerId);
    }
    const directory = await readWorldDirectory(actor, workspaceId, { participants: [...ids] });
    const names = new Map(directory.people.map(p => [p.id, p.name]));
    if (directory.viewer.id !== memberId || !names.has(memberId)) return null;
    // A rejoin can preserve the member ID while retiring the conversation.
    const current = await participants(prisma, workspaceId, [...ids]);
    const epochs = new Map(current.map(p => [p.id, p.practiceEpoch]));
    const visible = results.filter(row => names.has(row.peerId) && epochs.get(row.peerId) === row.peerEpoch &&
      epochs.get(memberId) === row.viewerEpoch);
    const decisions = visible.flatMap(row => {
      if (row.kind !== "ACCEPT" && row.kind !== "DECLINE") return [];
      const { kind, at, answeredByMe, actionId, title, status, due, ownerId } = row;
      const owner = ownerId && epochs.has(ownerId) ? names.get(ownerId) : null;
      return [{ kind, at, answeredByMe, peer: names.get(row.peerId)!, actionId, title, status, due,
        assignedToMe: ownerId === memberId, owner: owner ?? null } as const];
    });
    return { incoming: visible.some(row => row.kind === "OFFER"), decisions };
  } catch (error) {
    // A member can use Today without access to World conversations.
    if (error instanceof AppError && [403, 404].includes(error.status)) return null;
    throw error;
  }
}

export async function hasIncomingWorldHandoff(actor: AppActor, workspaceId: string, memberId: string) {
  return !!(await readMemberHandoffs(actor, workspaceId, memberId))?.incoming;
}
