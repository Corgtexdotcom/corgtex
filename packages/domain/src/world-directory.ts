import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import { getMcpOrigin, getSupportAuthorizationContext, prisma, type AppActor, type HumanActor } from "@corgtex/shared";
import { requireFocusDiscussion, requireLockedAssignedAction } from "./action-focus";
import { requireTaskProposalRevision, updateAction } from "./actions";
import { requireWorkspaceOperation } from "./agent-operation-authorization";
import { isGlobalOperator } from "./auth";
import { captureReadableDigestInputs, mergeArtifactInputProofs } from "./digest-lineage";
import { invariant } from "./errors";
import { indexRoster } from "./member-roster";
import { gatherModuleAccessContext } from "./module-access";
import { getModuleManifests, resolveAllModuleAccess } from "./modules";
import { practiceMemberWhere } from "./practices";
import { activeRoleAssignmentWhere } from "./role-assignment-activity";
import {
  captureArtifactReadHeadObservation, captureReadableDirectoryInputs, captureReadableWorkItemInputs,
  collectWorkItemReadSnapshot, withArtifactCountReleaseSnapshot, type LineageRoot,
} from "./source-lineage";
import { requireTaskBatchRevision } from "./world-operations";
import { acquireWorkItemAdvisoryLock } from "./work-item-versions";

function eligible(workspaceId: string): Prisma.MemberWhereInput {
  return { ...practiceMemberWhere(workspaceId), AND: [{ user: { globalRole: { not: "OPERATOR" } } }] };
}

// A single value keeps a missing pilot ID from enabling the whole deployment.
// Older revisions recognize only "1" and safely hide a scoped pilot.
export function worldEnabledForWorkspace(workspaceId: string) {
  const rollout = process.env.CORGTEX_WORLD;
  return rollout === "1" || (workspaceId.length > 0 && rollout === `workspace:${workspaceId}`);
}

function requireSession(actor: AppActor, workspaceId: string): asserts actor is HumanActor {
  invariant(worldEnabledForWorkspace(workspaceId), 404, "NOT_FOUND", "World is unavailable.");
  invariant(actor.kind === "user" && !actor.user.isSupportAccount && !isGlobalOperator(actor)
    && !getMcpOrigin() && !getSupportAuthorizationContext()?.origin, 403, "FORBIDDEN", "Use a direct member session.");
}

/** Both the world and its flat view require an active, direct human session.
 * As in Focus, nav access controls visibility. Individual commands still go
 * through the domain service responsible for the underlying record. */
export async function requireWorldAccess(tx: Prisma.TransactionClient, actor: AppActor, workspaceId: string) {
  requireSession(actor, workspaceId);
  const membership = await requireWorkspaceOperation({ actor, workspaceId, tx, operation: "list_actions" });
  invariant(membership && !getSupportAuthorizationContext()?.origin, 403, "FORBIDDEN", "Direct membership required.");
  const member = await tx.member.findFirst({
    where: { ...eligible(workspaceId), id: membership.id, userId: actor.user.id, workspace: { slug: { not: "jnj-demo" } } },
    select: { id: true, userId: true, role: true, practiceEpoch: true },
  });
  invariant(member, 403, "FORBIDDEN", "Active human membership required.");
  const context = await gatherModuleAccessContext({ workspaceId, role: member.role, memberId: member.id, db: tx });
  const levels = resolveAllModuleAccess(context, getModuleManifests());
  const access = {
    members: levels.members ?? "none", actions: levels.actions ?? "none",
    roles: levels.roles ?? "none", circles: levels.circles ?? "none",
  };
  const canSeeAgents = !!context.flags.AGENT_GOVERNANCE && (levels["agent-governance"] ?? "none") !== "none";
  const canReadProposals = (levels.proposals ?? "none") !== "none";
  const canReviewAgents = canSeeAgents && canReadProposals
    && (member.role === "ADMIN" || member.role === "FACILITATOR");
  return { memberId: member.id, userId: member.userId, practiceEpoch: member.practiceEpoch,
    admin: member.role === "ADMIN", access, canSeeAgents, canReviewAgents, canReadProposals };
}

type Access = Awaited<ReturnType<typeof requireWorldAccess>>;

/** Navigation is optional. An unavailable or unauthorized world must never
 * prevent opening the existing workspace. The destination authorizes again. */
export async function canOpenWorld(actor: AppActor, workspaceId: string): Promise<boolean> {
  if (!worldEnabledForWorkspace(workspaceId)) return false;
  try {
    return (await requireWorldAccess(prisma, actor, workspaceId)).access.actions !== "none";
  } catch {
    return false;
  }
}

type DirectoryKind = "Circle" | "Role" | "Member" | "User" | "RoleAssignment";
type WorldAction = {
  id: string; title: string; status: "OPEN" | "IN_PROGRESS"; assigneeId: string | null; circleId: string | null;
  version: number; updatedAt: string; due: string | null; canComplete: boolean;
};

// The existing exact-total work list supports 10,000 candidates per source.
// Read one more page at the boundary to distinguish exhaustion from overflow.
async function scan<T extends { id: string }>(
  size: number, load: (after: string | undefined) => Promise<T[]>, consume: (rows: T[]) => Promise<void>,
) {
  let after: string | undefined;
  let scanned = 0;
  for (;;) {
    const rows = await load(after);
    if (!rows.length) return;
    scanned += rows.length;
    invariant(scanned <= 10_000, 409, "SOURCE_READ_SCAN_LIMIT", "This workspace exceeds the world view's scan limit.");
    const next = rows.at(-1)!.id;
    invariant(rows.length <= size && after !== next, 409, "SOURCE_CHANGED", "Directory changed while loading.");
    await consume(rows);
    if (rows.length < size) return;
    after = next;
  }
}

// Narrow a partial read before scanning. All scopes use the same admission
// and release checks, including active membership and assignment expiry.
type Scope = "all" | "circles" | { participants: string[]; actionId?: string } | { circleId: string; roleId?: string };
async function collectDirectory(actor: AppActor, workspaceId: string, { access, memberId, admin }: Access, scope: Scope) {
  const proofs: LineageRoot[][] = [];
  async function admit<T extends { id: string }>(kind: DirectoryKind, records: T[]) {
    const captured = await captureReadableDirectoryInputs(actor, workspaceId, kind, records)
      ?? await captureReadableDigestInputs({ actor, workspaceId, kind, records });
    proofs.push(captured.roots);
    return captured.records;
  }
  const workspace = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { id: true, name: true } });
  const names = await captureReadableDigestInputs({ actor, workspaceId, kind: "Workspace", records: [workspace] });
  proofs.push(names.roots);

  const owners = typeof scope === "object" && "circleId" in scope ? scope : undefined;
  const conversation = typeof scope === "object" && "participants" in scope ? scope : undefined;
  const participants = conversation?.participants;
  const active = { workspaceId, archivedAt: null, ...(owners && { id: owners.circleId }) };
  const openRole = { archivedAt: null, circle: active, ...(owners?.roleId && { id: owners.roleId }) };
  const assignments = { role: openRole, ...activeRoleAssignmentWhere() };
  const members: Parameters<typeof indexRoster>[0][number][] = [];
  if (scope !== "circles" && access.members !== "none") {
    await scan(75, after => prisma.member.findMany({
      where: {
        ...eligible(workspaceId),
        id: { ...(after && { gt: after }), ...(participants && { in: participants }) },
        ...(owners && { roleAssignments: { some: assignments } }),
      },
      select: { id: true, practiceEpoch: true, user: { select: { id: true, displayName: true } } },
      orderBy: { id: "asc" }, take: 75,
    }), async rows => {
      const admitted = await admit("Member", rows);
      const profiles = new Set((await admit("User", admitted.map(row => row.user))).map(row => row.id));
      for (const row of admitted) if (profiles.has(row.user.id)) members.push(row);
    });
  }
  const roster = indexRoster(members);
  const people = [...roster.values()].map(({ id, name }) => ({ id, name }));
  const viewer = { id: memberId, name: roster.get(memberId)?.name ?? "You", admin };

  const circles: { id: string; name: string; purpose: string; parentId: string | null }[] = [];
  if ((!participants || conversation?.actionId) && access.circles !== "none") {
    const taskCircle = conversation?.actionId ? { actions: { some: { workspaceId, id: conversation.actionId } } } : {};
    await scan(75, after => prisma.circle.findMany({
      where: { AND: [active], ...taskCircle, ...(after && { id: { gt: after } }) },
      select: { id: true, name: true, purposeMd: true, parentCircleId: true }, orderBy: { id: "asc" }, take: 75,
    }), async rows => {
      for (const { id, name, purposeMd, parentCircleId } of await admit("Circle", rows)) {
        circles.push({ id, name, purpose: purposeMd ?? "", parentId: parentCircleId });
      }
    });
  }
  const circleIds = new Set(circles.map(row => row.id));
  for (const row of circles) if (row.parentId && !circleIds.has(row.parentId)) row.parentId = null;

  const roles = new Map<string, {
    id: string; circleId: string; name: string; purpose: string; accountabilities: string[]; memberIds: string[];
  }>();
  if ((scope === "all" || owners) && access.roles !== "none" && circles.length) {
    await scan(75, after => prisma.role.findMany({
      where: { AND: [openRole], ...(after && { id: { gt: after } }) },
      select: { id: true, name: true, circleId: true, purposeMd: true, accountabilities: true },
      orderBy: { id: "asc" }, take: 75,
    }), async rows => {
      for (const { id, circleId, name, purposeMd, accountabilities } of await admit("Role", rows)) {
        if (circleIds.has(circleId)) roles.set(id, {
          id, circleId, name, purpose: purposeMd ?? "", accountabilities, memberIds: [],
        });
      }
    });
  }
  let expiresAt = Infinity;
  if (roles.size && people.length) {
    const filter = { ...assignments, member: eligible(workspaceId) };
    await scan(75, after => prisma.roleAssignment.findMany({
      where: { ...filter, ...(after && { id: { gt: after } }) },
      select: { id: true, roleId: true, memberId: true, expiresAt: true }, orderBy: { id: "asc" }, take: 75,
    }), async rows => {
      for (const row of await admit("RoleAssignment", rows)) {
        const role = roles.get(row.roleId);
        if (!role || !roster.has(row.memberId)) continue;
        role.memberIds.push(row.memberId);
        if (row.expiresAt) expiresAt = Math.min(expiresAt, row.expiresAt.getTime());
      }
    });
  }
  const view = {
    workspace: { id: workspaceId, name: names.records[0]?.name ?? "Workspace" },
    viewer, people, circles,
    // Full and role-scoped reads share this ordered, viewer-authorized projection.
    // An expired assignment changes it even if nobody performed a write.
    roles: [...roles.values()].map(role => ({
      ...role, revision: createHash("sha256").update(JSON.stringify(role)).digest("hex"),
    })),
  };
  return { view, proofs, expiresAt, circleIds, roster };
}

function mergeHeads(target: Map<string, string>, source: ReadonlyMap<string, string>) {
  for (const [key, stamp] of source) {
    invariant(!target.has(key) || target.get(key) === stamp, 409, "SOURCE_CHANGED", "Source lineage changed.");
    target.set(key, stamp);
  }
}

/** Release the original directory and action observations together. Never use
 * an author as an assignee or render a foreign key to a withheld record. */
export async function readWorldDirectory(actor: AppActor, workspaceId: string, scope: Scope = "all") {
  const access = await requireWorldAccess(prisma, actor, workspaceId);
  const { value, heads } = await captureArtifactReadHeadObservation(() => collectDirectory(actor, workspaceId, access, scope));
  const { view, proofs, roster, circleIds, expiresAt } = value;
  const actions: WorldAction[] = [];
  const actionId = typeof scope === "object" && "participants" in scope ? scope.actionId : undefined;
  if ((scope === "all" || actionId) && access.access.actions !== "none") {
    const work = await collectWorkItemReadSnapshot(workspaceId, async tx => {
      const items: WorldAction[] = [];
      const observations = new Map<string, string>();
      const roots: LineageRoot[] = [];
      await scan(100, after => tx.action.findMany({
        where: { workspaceId, archivedAt: null, isPrivate: false, duplicateOfActionId: null,
          status: { in: ["OPEN", "IN_PROGRESS"] }, id: actionId ?? (after ? { gt: after } : undefined) },
        orderBy: { id: "asc" }, take: 100,
      }), async rows => {
        // Canonical full rows are needed for lineage verification, but only
        // these authorized summaries survive each page.
        const admitted = await captureReadableWorkItemInputs(actor, workspaceId, "Action", rows, tx);
        roots.push(...admitted.roots);
        mergeHeads(observations, admitted.heads);
        for (const { id, title, status, version, updatedAt, dueAt, assigneeMemberId, circleId } of rows) {
          if (!admitted.ids.has(id)) continue;
          invariant(status === "OPEN" || status === "IN_PROGRESS", 409, "SOURCE_CHANGED", "Action changed.");
          const assigneeId = assigneeMemberId && roster.has(assigneeMemberId) ? assigneeMemberId : null;
          items.push({ id, title, status, version, updatedAt: updatedAt.toISOString(), due: dueAt?.toISOString() ?? null,
            assigneeId, circleId: circleId && circleIds.has(circleId) ? circleId : null, canComplete: assigneeId === access.memberId });
        }
      });
      return { items, observations, roots };
    });
    actions.push(...work.items);
    mergeHeads(heads, work.observations);
    proofs.push(work.roots);
  }
  return withArtifactCountReleaseSnapshot(actor, workspaceId, mergeArtifactInputProofs(...proofs), async () => {}, async tx => {
    const current = await requireWorldAccess(tx, actor, workspaceId);
    invariant(isDeepStrictEqual(current, access), 409, "SOURCE_CHANGED", "Membership or access changed.");
    // Support grants and merged membership are independent of a profile's content hash.
    if (roster.size) {
      const active = await tx.member.count({ where: { ...eligible(workspaceId), id: { in: [...roster.keys()] } } });
      invariant(active === roster.size, 409, "SOURCE_CHANGED", "The member directory changed.");
    }
    invariant(expiresAt > Date.now(), 409, "SOURCE_CHANGED", "A role assignment expired.");
    return { ...view, actions };
  }, heads, { directory: true });
}

export async function completeWorldAction(actor: AppActor, workspaceId: string, command: {
  actionId: string; expectedVersion: number; expectedUpdatedAt: string; completedVia?: string;
  expectedDiscussionRevision?: string; expectedBatchRevision?: string; expectedProposalRevision?: string;
}) {
  requireSession(actor, workspaceId);
  const { actionId, expectedVersion, expectedUpdatedAt } = command;
  invariant(typeof actionId === "string" && actionId.trim() && Number.isSafeInteger(expectedVersion)
    && expectedVersion > 0 && typeof expectedUpdatedAt === "string", 400, "INVALID_INPUT", "An action and its revision are required.");
  return prisma.$transaction(async tx => {
    await acquireWorkItemAdvisoryLock(tx, "Action", actionId);
    const viewer = await requireWorldAccess(tx, actor, workspaceId);
    invariant(viewer.access.actions !== "none" && viewer.access.members !== "none", 403, "FORBIDDEN", "Work is unavailable.");
    const member = { id: viewer.memberId, practiceEpoch: viewer.practiceEpoch };
    const action = await requireLockedAssignedAction(tx, actor, workspaceId, member, actionId, expectedVersion, expectedUpdatedAt);
    await requireFocusDiscussion(tx, actor, workspaceId, member, actionId, command.expectedDiscussionRevision);
    await requireTaskBatchRevision(tx, actor, workspaceId, actionId, command.expectedBatchRevision);
    await requireTaskProposalRevision(tx, actor, workspaceId, viewer.canReadProposals ? action.proposalId : null,
      command.expectedProposalRevision);
    // completeAction is an MCP-only command. Direct member writes follow the
    // same writer (and lineage, event and audit trail) as the Actions and Focus views.
    await updateAction(actor, { workspaceId, actionId, expectedVersion, status: "COMPLETED",
      // Older World tabs sent only the task revision.
      completedVia: command.completedVia ?? "Marked complete by the assignee in World.", _tx: tx });
    return { id: actionId, status: "COMPLETED" as const };
  });
}
