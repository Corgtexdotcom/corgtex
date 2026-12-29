import { env, prisma, type AppActor } from "@corgtex/shared";
import type { AgentIdentity, Prisma } from "@prisma/client";
import { z } from "zod";
import { isAgentEnabled } from "./agent-config";
import { captureReviewPage, readRevisions, worldAgentReview, type RevisionSummary } from "./agent-revisions";
import { AGENT_REGISTRY } from "./agent-registry";
import { submitAgentFeedback, triggerAgentRun } from "./agent-runs";
import { checkBudget } from "./cost-budget";
import { DigestReadRelease } from "./digest-lineage";
import { AppError, invariant } from "./errors";
import { readableArtifactIds } from "./source-lineage";
import { recentFollowUps, reviewPrefix } from "./task-origins";
import { requireWorldAccess, worldEnabledForWorkspace } from "./world-directory";

const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\u0000]+$/);
const id = text(191);
export const worldAgentCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("AGENT_ASK"), agentId: id, text: text(8000) }),
  z.strictObject({ kind: z.literal("AGENT_REPLY"), agentId: id, runId: id, stepId: id, text: text(4000) }),
]);
export type WorldAgentCommand = z.infer<typeof worldAgentCommand>;
type AgentReview = {
  runId: string; stepId: string; question: string; review: string; askedAt: string;
};
export type WorldAgent = {
  id: string; name: string; key: string; circleIds: string[]; external: boolean;
  status: "AVAILABLE" | "PAUSED" | "PENDING" | "RUNNING" | "WAITING_APPROVAL" | "EXTERNAL" | "DISCONNECTED";
  runId: string | null; stepId: string | null; question: string | null; review: string | null;
  askedAt?: string; otherReviews?: AgentReview[]; moreReviews?: boolean; working?: boolean;
  revisions?: RevisionSummary[]; moreRevisions?: boolean;
  canAsk: boolean; canReply: boolean;
};

async function access(actor: AppActor, workspaceId: string, db: Prisma.TransactionClient = prisma) {
  const member = await requireWorldAccess(db, actor, workspaceId);
  return {
    memberId: member.memberId,
    enabled: member.canSeeAgents,
    circles: member.access.circles !== "none",
    review: member.canReviewAgents,
    actions: member.access.actions !== "none",
    admin: member.admin,
  };
}

export { worldAgentReview };

type Activity = Pick<WorldAgent, "status" | "runId" | "question" | "review" | "stepId" | "askedAt" | "otherReviews" | "moreReviews">;
const reviewLimit = 6;

async function currentActivity(release: DigestReadRelease, keys: string[], runIds?: string[]) {
  const { workspaceId } = release;
  const activity = new Map<string, Activity>();
  const unresolved = new Set(keys);
  const examined: string[] = [];
  // Review before running before pending (PostgreSQL enum order). A more
  // recent private request must not mask another author's visible question.
  // Bound the sample and hydrate only current runs, never completed history.
  while (unresolved.size && examined.length < 200) {
    // Seven visible checkpoints establish a full page and its overflow.
    // Keep scanning when earlier candidates were withheld or for other agents.
    const take = Math.min(examined.length ? 20 : reviewLimit + 1, 200 - examined.length);
    const candidates = await prisma.agentRun.findMany({
      where: {
        workspaceId, agentKey: { in: [...unresolved] }, id: { in: runIds, notIn: examined },
        status: { in: ["PENDING", "RUNNING", "WAITING_APPROVAL"] },
      },
      orderBy: [{ status: "desc" }, { createdAt: "desc" }, { id: "desc" }], take,
      include: { steps: {
        where: { name: "approval-checkpoint", status: "PENDING", humanFeedback: null },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1,
      } },
    });
    if (!candidates.length) break;
    examined.push(...candidates.map(run => run.id));
    const { runs, steps } = await captureReviewPage(release, candidates);
    const checkpoints = new Map(steps.map(step => [step.agentRunId, step]));
    for (const run of runs) {
      if (!unresolved.has(run.agentKey)) continue;
      const status = run.status;
      if (status !== "WAITING_APPROVAL" && status !== "RUNNING" && status !== "PENDING") continue;
      const step = checkpoints.get(run.id);
      const review = step && worldAgentReview(run, step);
      let body = review?.review ?? null;
      if (review?.proposalId) {
        const proposals = await prisma.proposal.findMany({ where: { workspaceId, id: review.proposalId, archivedAt: null } });
        const [visible] = (await release.capture("Proposal", proposals)).records;
        if (!visible) continue;
        body = `${visible.title}\n\n${review.review}`;
      }
      const current = activity.get(run.agentKey);
      if (!step || !review || !body) {
        if (!current) activity.set(run.agentKey, { status, runId: run.id, stepId: null, question: null, review: null });
        if (status !== "WAITING_APPROVAL") unresolved.delete(run.agentKey);
        continue;
      }
      // Keep one colleague on the map. Only count a second question after
      // its run, checkpoint and any related proposal have all been admitted.
      const item = { runId: run.id, stepId: step.id, question: review.question, review: body, askedAt: step.createdAt.toISOString() };
      if (!current?.stepId) {
        activity.set(run.agentKey, { status, ...item });
      } else if ((current.otherReviews?.length ?? 0) < reviewLimit - 1) {
        (current.otherReviews ??= []).push(item);
      } else {
        current.moreReviews = true;
        unresolved.delete(run.agentKey);
      }
    }
    if (candidates.length < take) break;
  }
  return activity;
}

// Each identity or assignment can have different upstream permissions.
// Capture a small number concurrently while retaining the same final release
// snapshot, candidate order and per-record omission of unverified sources.
async function directoryRows<T extends { id: string }>(
  release: DigestReadRelease, kind: "AgentIdentity" | "CircleAgentAssignment", rows: T[],
) {
  const admitted: T[] = [];
  for (let start = 0; start < rows.length; start += 4) {
    const page = await Promise.all(rows.slice(start, start + 4).map(row => release.capture(kind, [row])));
    for (const item of page) admitted.push(...item.records);
  }
  return admitted;
}

// Jobs precede AgentRun creation. Only the author can see their pending
// request during this gap. The query deliberately omits prompts and results.
async function authoredJobs(workspaceId: string, userId: string) {
  const jobs = await prisma.$queryRaw<{ type: string; status: "RUNNING" | "PENDING" }[]>`
    SELECT DISTINCT j.type, j.status FROM "WorkflowJob" j
    WHERE j."workspaceId" = ${workspaceId} AND j.status IN ('PENDING','RUNNING')
      AND j.type IN ('agent.proposal-drafting', 'agent.constitution-update-trigger')
      AND (EXISTS (SELECT 1 FROM "AgentRequestInput" r
        WHERE r."workspaceId" = j."workspaceId" AND r."userId" = ${userId}
          AND r.id = j.payload->>'requestInputId')
        OR EXISTS (SELECT 1 FROM "AgentFeedbackInput" f
        WHERE f."workspaceId" = j."workspaceId" AND f."userId" = ${userId}
          AND f.id = j.payload->>'feedbackInputId'))`;
  return new Map(jobs.map(job => [job.type.slice("agent.".length), job.status]));
}

type Selection = { agentId?: string; runIds?: string[]; reviewer?: string; revisions?: true | string; revisionPage?: number };

async function project(actor: AppActor, workspaceId: string, visibleCircleIds: string[], select: Selection = {}) {
  const scope = await access(actor, workspaceId);
  if (!scope.enabled || (select.reviewer && (!scope.review || !scope.actions || select.reviewer !== scope.memberId))) {
    return { rows: [], canManageAgents: false };
  }
  const release = new DigestReadRelease(actor, workspaceId);
  const identities = await directoryRows(release, "AgentIdentity", await prisma.agentIdentity.findMany({
    where: { workspaceId, id: select.agentId, isActive: true, archivedAt: null,
      agentKey: select.reviewer ? { in: ["proposal-drafting", "constitution-update-trigger"] } : { not: "__workspace__" } },
    orderBy: [{ displayName: "asc" }, { id: "asc" }],
  }));
  if (!identities.length) return { rows: [], canManageAgents: scope.admin };
  const internal = identities.filter(i => i.memberType === "INTERNAL" && Object.hasOwn(AGENT_REGISTRY, i.agentKey));
  const keys = internal.map(i => i.agentKey);
  const [assignments, activity, enabled, credentials, workspace, budget, jobs, revisions] = await Promise.all([
    scope.circles && visibleCircleIds.length ? prisma.circleAgentAssignment.findMany({
      where: { agentIdentityId: { in: identities.map(i => i.id) }, circleId: { in: visibleCircleIds }, circle: { workspaceId, archivedAt: null } },
      orderBy: [{ assignedAt: "asc" }, { id: "asc" }],
    }) : [],
    currentActivity(release, scope.review ? keys : [], select.runIds),
    Promise.all(keys.map(async key => [key, await isAgentEnabled(workspaceId, key)] as const)),
    scope.admin && !select.reviewer ? prisma.agentCredential.findMany({
      where: { workspaceId, isActive: true, id: { in: identities.flatMap(i => i.linkedCredentialId ? [i.linkedCredentialId] : []) } },
      select: { id: true },
    }) : [],
    prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { plan: true } }),
    prisma.modelUsageBudget.findUnique({ where: { workspaceId }, select: { monthlyCostCapUsd: true } }),
    !select.reviewer && scope.review && actor.kind === "user" && keys.length ? authoredJobs(workspaceId, actor.user.id) : new Map<string, "RUNNING" | "PENDING">(),
    select.revisions && scope.review && scope.actions && actor.kind === "user" && keys.length
      ? readRevisions(release, keys, actor.user.id, select.revisions === true ? undefined : select.revisions, select.revisionPage) : undefined,
  ]);
  const safe = await directoryRows(release, "CircleAgentAssignment", assignments);
  const circles = (await release.captureDirectory("Circle", [...new Set(safe.map(a => a.circleId))].map(id => ({ id })))).records;
  const allowed = new Set(circles.map(c => c.id));
  const assignmentsById = new Map<string, string[]>();
  for (const { agentIdentityId, circleId } of safe) {
    if (allowed.has(circleId)) assignmentsById.set(agentIdentityId, [...(assignmentsById.get(agentIdentityId) ?? []), circleId]);
  }

  const enabledByKey = new Map(enabled);
  const activeCredentials = new Set(credentials.map(c => c.id));
  const available = workspace.plan !== "CORE_FREE" && (!budget || Number(budget.monthlyCostCapUsd) !== 0) && !env.AGENT_KILL_SWITCH;
  const projected = identities.map(identity => {
    const { id, agentKey, displayName: name, linkedCredentialId } = identity;
    const external = identity.memberType === "EXTERNAL";
    const current = !external ? activity.get(agentKey) : undefined;
    const job = !external ? jobs.get(agentKey) : undefined;
    const history = external ? [] : revisions?.items.filter(item => item.agentKey === agentKey) ?? [];
    const connected = linkedCredentialId && activeCredentials.has(linkedCredentialId);
    // The native worker cannot reserve a maximum spend per invocation. Keep
    // capped identities read-only until it can enforce the declared ceiling.
    const ready = !!enabledByKey.get(agentKey) && available && identity.maxSpendPerRunCents === null &&
      identity.maxRunsPerDay !== 0 && identity.maxRunsPerHour !== 0;
    const agent: WorldAgent = {
      id, name, key: external ? "external" : agentKey, circleIds: assignmentsById.get(id) ?? [], external,
      status: external ? (scope.admin && !connected ? "DISCONNECTED" : "EXTERNAL")
        : current?.status ?? job ?? (ready ? "AVAILABLE" : "PAUSED"),
      runId: current?.runId ?? null, stepId: current?.stepId ?? null,
      question: current?.question ?? null, review: current?.review ?? null,
      askedAt: current?.askedAt, otherReviews: current?.otherReviews, moreReviews: current?.moreReviews,
      working: !!job,
      canAsk: !external && !job && ready && scope.review && agentKey === "proposal-drafting",
      canReply: !external && ready && scope.review && !!current?.stepId,
    };
    if (history.length) {
      // Only join questions already visible on this page. An older receipt
      // still opens independently, without exposing another checkpoint.
      const visible = new Set(questions(agent).map(item => item.stepId));
      agent.revisions = history.map(({ stepId, title, submittedAt, status, nextStepId }) => ({
        stepId, title, submittedAt, status,
        ...(status === "ready" && nextStepId && visible.has(nextStepId) && { nextStepId }),
      }));
    }
    if (!external && revisions?.more.has(agentKey)) agent.moreRevisions = true;
    const earlier = external ? [] : (revisions?.earlier ?? []).filter(item => item.agentKey === agentKey)
      .map(({ stepId, title, submittedAt, status }) => ({ stepId, title, submittedAt, status, name }));
    const pinned = history.find(item => item.stepId === select.revisions);
    const detail = pinned && { ...pinned, name };
    return { identity, agent, detail, earlier };
  });
  return release.finish({ rows: projected, canManageAgents: scope.admin }, async tx => {
    const now = await access(actor, workspaceId, tx);
    invariant(now.enabled && now.memberId === scope.memberId && (!scope.review || now.review) && (!scope.admin || now.admin) && (!scope.circles || now.circles),
      403, "FORBIDDEN", "Agent directory access changed.");
    if (revisions) {
      invariant(now.actions, 403, "FORBIDDEN", "Work is unavailable.");
      await revisions.validate(tx);
    }
    if (select.reviewer) {
      invariant(now.actions, 403, "FORBIDDEN", "Work is unavailable.");
      const steps = projected.flatMap(({ agent }) => questions(agent).map(item => item.stepId));
      if (steps.length) {
        const pending = await tx.agentStep.count({ where: {
          id: { in: steps }, name: "approval-checkpoint", status: "PENDING", humanFeedback: null,
          agentRun: { workspaceId, status: "WAITING_APPROVAL", approvalRequired: true },
        } });
        invariant(pending === steps.length, 409, "SOURCE_CHANGED", "A question changed during review.");
      }
    }
  });
}

export async function readWorldAgents(actor: AppActor, workspaceId: string, visibleCircleIds: string[]) {
  const { rows, canManageAgents } = await project(actor, workspaceId, visibleCircleIds, { revisions: true });
  return { agents: rows.map(row => row.agent), canManageAgents };
}

function questions(agent: WorldAgent) {
  const { id: agentId, name, canReply, runId, stepId, question, review, askedAt } = agent;
  if (!runId || !stepId || !question || !review || !askedAt) return [];
  return [{ runId, stepId, question, review, askedAt }, ...(agent.otherReviews ?? [])]
    .map(item => ({ ...item, agentId, name, canReply }));
}

// Omit other authors' private jobs before taking the sample. This is only a
// candidate filter. World still verifies the agent, run, step and proposal,
// including runs without a workflow job.
export async function readAgentQuestions(actor: AppActor, workspaceId: string, memberId: string, revisionPage = 1) {
  if (!worldEnabledForWorkspace(workspaceId) || actor.kind !== "user" || !memberId) return null;
  const candidates = await prisma.$queryRaw<{ id: string }[]>`
    SELECT r.id FROM "AgentRun" r
    LEFT JOIN "WorkflowJob" j ON j.id = r."triggerRef" AND j."workspaceId" = r."workspaceId"
    LEFT JOIN "AgentRequestInput" a ON a.id = j.payload->>'requestInputId' AND a."workspaceId" = r."workspaceId"
    LEFT JOIN "AgentFeedbackInput" f ON f.id = j.payload->>'feedbackInputId' AND f."workspaceId" = r."workspaceId"
    WHERE r."workspaceId" = ${workspaceId} AND r.status = 'WAITING_APPROVAL' AND r."approvalRequired"
      AND r."agentKey" IN ('proposal-drafting','constitution-update-trigger')
      AND (a.id IS NULL OR a."userId" = ${actor.user.id}) AND (f.id IS NULL OR f."userId" = ${actor.user.id})
    ORDER BY r."createdAt" DESC, r.id DESC LIMIT 200`;
  if (!candidates.length && !await prisma.agentFeedbackInput.findFirst({
    where: { workspaceId, userId: actor.user.id }, select: { id: true },
  })) return null;
  try {
    const { rows } = await project(actor, workspaceId, [], {
      reviewer: memberId, runIds: candidates.map(r => r.id), revisions: true, revisionPage,
    });
    const items = rows.flatMap(({ agent }) => questions(agent)).map(({ name, stepId, review, askedAt, canReply }) =>
      ({ name, stepId, title: review.split("\n", 1)[0].slice(0, 110), askedAt, canReply }));
    const revisions = rows.flatMap(({ agent }) => (agent.revisions ?? []).map(item => ({ ...item, name: agent.name })))
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
    const moreRevisions = rows.some(({ agent }) => agent.moreRevisions);
    if (!rows.length || (!items.length && !revisions.length && !moreRevisions && revisionPage === 1)) return null;
    return {
      items, revisions, more: rows.some(({ agent }) => agent.moreReviews),
      ...(moreRevisions && { moreRevisions }),
      ...(revisionPage > 1 && { earlier: rows.flatMap(row => row.earlier)
        .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)) }),
    };
  } catch (error) {
    if (error instanceof AppError && [403, 404].includes(error.status)) return null;
    throw error;
  }
}

// Pin the step, independent of the latest six questions shown on the map.
// A feedback input and its continuation job are committed together. On a
// lost acknowledgement confirm only the current author's own submission.
async function questionDetail(actor: AppActor, workspaceId: string, stepId: string, includeWork: boolean) {
  invariant(id.safeParse(stepId).success, 400, "INVALID_INPUT", "Invalid question.");
  const viewer = await requireWorldAccess(prisma, actor, workspaceId);
  invariant(viewer.canReviewAgents && viewer.access.actions !== "none", 403, "FORBIDDEN", "Review unavailable.");
  const memberId = viewer.memberId;
  const step = await prisma.agentStep.findFirst({
    where: { id: stepId, name: "approval-checkpoint", agentRun: { workspaceId } },
    select: { agentRunId: true, status: true },
  });
  // Keep the source release check last. A hidden question or receipt returns
  // no work, even if the same reviewer can still open the shared task.
  const followUps = step && includeWork && process.env.CORGTEX_MEMBER_HOME === "1"
    ? await recentFollowUps(prisma, actor, workspaceId, reviewPrefix(viewer.userId) + stepId) : [];
  if (step?.status === "PENDING") {
    const { rows } = await project(actor, workspaceId, [], { reviewer: memberId, runIds: [step.agentRunId] });
    const item = rows.flatMap(({ agent }) => questions(agent)).find(q => q.stepId === stepId);
    if (item) return { workspaceId, memberId, item: { ...item, followUps }, sent: false };
  }
  if (step?.status === "COMPLETED") {
    const { rows } = await project(actor, workspaceId, [], { reviewer: memberId, runIds: [], revisions: stepId });
    const revision = rows.find(row => row.detail)?.detail;
    if (revision) return { workspaceId, memberId, item: null, sent: true, revision: { ...revision, followUps } };
  }
  const now = await access(actor, workspaceId);
  invariant(now.review && now.actions && now.memberId === memberId, 403, "FORBIDDEN", "Review unavailable.");
  return { workspaceId, memberId, item: null, sent: false };
}

export function readWorldQuestion(actor: AppActor, workspaceId: string, stepId: string) {
  return questionDetail(actor, workspaceId, stepId, true);
}

export async function taskReviewLinks(actor: AppActor, workspaceId: string, ids: string[]) {
  if (!ids.length || process.env.CORGTEX_MEMBER_HOME !== "1" || !worldEnabledForWorkspace(workspaceId)) return [];
  const links: { stepId: string; name: string; answered: boolean }[] = [];
  for (const stepId of new Set(ids)) {
    try {
      const { item, revision } = await questionDetail(actor, workspaceId, stepId, false);
      const source = item ?? revision;
      if (source?.stepId === stepId) links.push({ stepId, name: source.name, answered: !!revision });
    } catch (error) {
      if (!(error instanceof AppError && [403, 404, 409].includes(error.status))) throw error;
    }
  }
  return links;
}

// Publication and source admission share a serializable transaction. Never
// resolve a stale form against the agent's newest question or another run.
export async function requireReviewSource(tx: Prisma.TransactionClient, actor: AppActor, workspaceId: string, stepId: string) {
  const viewer = await requireWorldAccess(tx, actor, workspaceId);
  invariant(viewer.canReviewAgents && viewer.access.actions !== "none", 403, "FORBIDDEN", "Review unavailable.");
  const run = await tx.agentRun.findFirst({
    where: { workspaceId, steps: { some: { id: stepId } }, status: "WAITING_APPROVAL", approvalRequired: true },
    include: { steps: {
      where: { name: "approval-checkpoint", status: "PENDING", humanFeedback: null },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1,
    } },
  });
  const step = run?.steps[0];
  const review = run && step && step.id === stepId && worldAgentReview(run, step);
  invariant(run && step && review, 404, "NOT_FOUND", "Review unavailable.");
  const identities = await tx.agentIdentity.findMany({
    where: { workspaceId, agentKey: run.agentKey, isActive: true, archivedAt: null, memberType: "INTERNAL" },
  });
  invariant((await readableArtifactIds(actor, workspaceId, "AgentIdentity", identities, tx)).size
    && (await readableArtifactIds(actor, workspaceId, "AgentRun", [run], tx)).has(run.id)
    && (await readableArtifactIds(actor, workspaceId, "AgentStep", [step], tx)).has(stepId),
  404, "NOT_FOUND", "Review unavailable.");
  if (review.proposalId) {
    const proposals = await tx.proposal.findMany({ where: { workspaceId, id: review.proposalId, archivedAt: null } });
    invariant((await readableArtifactIds(actor, workspaceId, "Proposal", proposals, tx)).has(review.proposalId),
      404, "NOT_FOUND", "Review unavailable.");
  }
  return reviewPrefix(viewer.userId) + stepId;
}

// Check volatile limits before consuming a review. The worker independently
// rechecks these when it executes. A receipt only confirms a queued job.
async function checkCapacity(identity: AgentIdentity) {
  const { workspaceId, agentKey, maxRunsPerDay, maxRunsPerHour } = identity;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const countSince = (gte: Date) => prisma.agentRun.count({ where: { workspaceId, agentKey, createdAt: { gte } } });
  const [running, daily, hourly] = await Promise.all([
    prisma.agentRun.count({ where: { workspaceId, status: { in: ["PENDING", "RUNNING"] } } }),
    maxRunsPerDay === null ? 0 : countSince(today),
    maxRunsPerHour === null ? 0 : countSince(new Date(Date.now() - 3_600_000)),
  ]);
  invariant(running < env.WORKSPACE_AGENT_MAX_CONCURRENCY && (maxRunsPerDay === null || daily < maxRunsPerDay) &&
    (maxRunsPerHour === null || hourly < maxRunsPerHour), 429, "RATE_LIMITED", "Agent capacity is currently exhausted.");
  invariant((await checkBudget(workspaceId)).allowed, 409, "BUDGET_EXCEEDED", "Agent budget is unavailable.");
}

export async function commandWorldAgent(actor: AppActor, workspaceId: string, command: WorldAgentCommand) {
  const parsed = worldAgentCommand.safeParse(command);
  invariant(parsed.success, 400, "INVALID_INPUT", "Invalid agent request.");
  const input = parsed.data;
  // Another question can become current between opening and sending. Recheck
  // the chosen run and its pending step through the same visibility rules.
  const { rows: [row] } = await project(actor, workspaceId, [], {
    agentId: input.agentId, runIds: input.kind === "AGENT_REPLY" ? [input.runId] : undefined,
  });
  invariant(row && (input.kind === "AGENT_ASK" ? row.agent.canAsk : row.agent.canReply &&
    row.agent.runId === input.runId && row.agent.stepId === input.stepId),
    403, "FORBIDDEN", "This agent action is unavailable. Refresh the workspace.");
  await checkCapacity(row.identity);
  if (input.kind === "AGENT_ASK") {
    const job = await triggerAgentRun(actor, { workspaceId, agentKey: "proposal-drafting", prompt: input.text });
    return { jobId: job.id };
  }
  const response = await submitAgentFeedback(actor, { workspaceId, agentRunId: input.runId, stepId: input.stepId, feedback: input.text });
  return { jobId: response.continuationJobId };
}
