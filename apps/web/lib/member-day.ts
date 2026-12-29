import { createHash } from "node:crypto";
import {
  AppError, getMemberBrief, listActions, readAgentQuestions, readMemberHandoffs, readRoleWork,
  requireWorkspaceMembership, resolveWorkspaceModuleAccess,
} from "@corgtex/domain";
import type { AppActor } from "@corgtex/shared";

export type DayView = "today" | "team";
const personalPages = ["trips", "requests", "stops", "stock", "votes", "consents", "confirmed", "untracked", "followup", "reviews"] as const;
type PersonalPages = Partial<Record<typeof personalPages[number], number>>;
export type DayPages = { page: number; work: number } & PersonalPages;
export const workPageSize = 12;

export function dayPages(page: unknown, work: unknown, personal: Partial<Record<keyof PersonalPages, unknown>> = {}): DayPages {
  const parse = (value: unknown) => {
    if (value == null) return 1;
    if (typeof value !== "string" || !/^[1-9]\d{0,7}$/.test(value)) throw new AppError(400, "INVALID_INPUT", "Invalid page.");
    return Number(value);
  };
  const pages: DayPages = { page: parse(page), work: parse(work) };
  for (const key of personalPages) {
    const value = parse(personal[key]);
    if (value > 100_000) throw new AppError(400, "INVALID_INPUT", "Invalid personal page.");
    if (value > 1) pages[key] = value;
  }
  return pages;
}

export async function readMemberDay(actor: AppActor, workspaceId: string, view: DayView, pages: DayPages) {
  if (process.env.CORGTEX_MEMBER_HOME !== "1" || actor.kind !== "user" || actor.user.isSupportAccount) {
    throw new AppError(404, "NOT_FOUND", "Member views are unavailable.");
  }
  const membership = await requireWorkspaceMembership({ actor, workspaceId });
  if (!membership || membership.id === "global-operator") throw new AppError(403, "FORBIDDEN", "Membership required.");
  const access = await resolveWorkspaceModuleAccess({ workspaceId, memberId: membership.id, role: membership.role });
  if (!access.actions || access.actions === "none") throw new AppError(403, "FORBIDDEN", "Work is unavailable.");

  const practices = process.env.CORGTEX_PRACTICES === "1";
  const commitments = process.env.CORGTEX_COMMITMENTS === "1";
  const options = { view, page: pages.page, practices, commitments: commitments && view === "today",
    ...(view === "today" && pages.stops && { stops: pages.stops }),
    ...(view === "today" && pages.consents && { consents: pages.consents }),
    ...(view === "today" && pages.votes && { votes: pages.votes }) };
  const handoffs = () => view === "today" && access.members && access.members !== "none"
    ? readMemberHandoffs(actor, workspaceId, membership.id) : null;
  const [initial, offered] = await Promise.all([getMemberBrief(actor, workspaceId, options), handoffs()]);
  if (initial.memberId !== membership.id) throw new AppError(409, "SOURCE_CHANGED", "Membership changed during the read.");
  // Read the original authorized action list with status and assignee already
  // applied. Never pass source proofs, markdown, emails or private drafts to the client.
  const work = await listActions(actor, workspaceId, {
    statuses: ["OPEN", "IN_PROGRESS"], sort: "due_asc",
    assigneeMemberId: view === "today" ? membership.id : undefined,
    skip: (pages.work - 1) * workPageSize, take: workPageSize,
  });
  // Accepting an offer creates or reassigns an Action in one transaction.
  // Do not straddle that change and present a gap or a duplicate obligation.
  // Resolve names only for assignees whose joins the action reader released.
  const actionOwnerIds = view === "team" ? work.items.flatMap(action =>
    action.assigneeMember?.isActive ? [action.assigneeMember.id] : []) : [];
  const [brief, latest, roleWork, questions] = await Promise.all([
    getMemberBrief(actor, workspaceId, actionOwnerIds.length ? { ...options, actionOwnerIds } : options), handoffs(),
    view === "today" && access.roles && access.roles !== "none" && access.circles && access.circles !== "none"
      ? readRoleWork(actor, workspaceId, membership.id, pages) : null,
    view === "today" && (membership.role === "ADMIN" || membership.role === "FACILITATOR")
      ? readAgentQuestions(actor, workspaceId, membership.id, pages.reviews) : null,
  ]);
  if (JSON.stringify(offered) !== JSON.stringify(latest) || brief.memberId !== membership.id || (view === "team" && brief.items.some(row => row.kind === "commitment"))
    || JSON.stringify(brief.shiftStops) !== JSON.stringify(initial.shiftStops)
    || JSON.stringify(brief.consents) !== JSON.stringify(initial.consents)
    || JSON.stringify(brief.votes) !== JSON.stringify(initial.votes)
    || brief.hasPeer !== initial.hasPeer || brief.total !== initial.total || JSON.stringify(brief.items) !== JSON.stringify(initial.items)) {
    throw new AppError(409, "SOURCE_CHANGED", "The handoff changed during the read.");
  }
  const tasks = work.items.map(action => {
    if (action.isPrivate || (action.status !== "OPEN" && action.status !== "IN_PROGRESS")) {
      throw new AppError(409, "SOURCE_CHANGED", "Work changed during the read.");
    }
    const assignee = action.assigneeMember?.isActive ? action.assigneeMember.id : null;
    const circle = access.circles && access.circles !== "none" && action.circle?.workspaceId === workspaceId
      && !action.circle.archivedAt ? action.circle : null;
    return {
      id: action.id, title: action.title, version: action.version, status: action.status,
      ...(circle && { circleName: circle.name }),
      owner: assignee && brief.ownerLabels && Object.hasOwn(brief.ownerLabels, assignee) ? brief.ownerLabels[assignee] : null,
      due: action.dueAt?.toISOString() ?? null,
    };
  });
  const rows = brief.items;
  const starter = view === "today" && actor.user.globalRole !== "OPERATOR"
    ? { memberId: membership.id, admin: membership.role === "ADMIN", hasPeer: Boolean(brief.hasPeer) }
    : undefined;
  const data = { view, rows, total: brief.total, pages, more: brief.hasMore, tasks, workTotal: work.total,
    workMore: pages.work * workPageSize < work.total, practices, commitments, ...(starter && { starter }),
    ...(view === "today" && practices && brief.shiftStops && { shiftStops: brief.shiftStops }),
    ...(view === "today" && practices && brief.consents && { consents: brief.consents }),
    ...(view === "today" && practices && brief.votes && { votes: brief.votes }),
    ...(latest?.incoming && { incomingHandoff: true }), ...(questions && { questions }),
    ...(latest?.decisions.length && { handoffDecisions: latest.decisions }),
    ...(roleWork?.deliveries && { deliveries: roleWork.deliveries }),
    ...(roleWork?.untracked && { untracked: roleWork.untracked }),
    ...(roleWork?.confirmed && { confirmed: roleWork.confirmed }),
    ...(roleWork?.followup && { followup: roleWork.followup }),
    ...(roleWork?.requests && { requests: roleWork.requests }), ...(roleWork?.stock && { stock: roleWork.stock }) };
  // Recheck all inventories on focus and before printing. The verification
  // response carries no details from any of them.
  const revision = createHash("sha256").update(JSON.stringify([workspaceId, brief.memberId, data])).digest("hex");
  return { ...data, revision, now: brief.now };
}

export type MemberDay = Awaited<ReturnType<typeof readMemberDay>>;
