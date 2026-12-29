import { prisma } from "@corgtex/shared";
import type { AgentFeedbackInput, AgentRun, AgentStep, Prisma, WorkflowJobStatus } from "@prisma/client";
import { z } from "zod";
import type { DigestReadRelease } from "./digest-lineage";
import { invariant } from "./errors";
import { captureArtifactInputProof, collectWorkItemReadSnapshot, readableArtifactIds } from "./source-lineage";

const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\u0000]+$/);
const draft = z.object({ title: text(1000), bodyMd: text(100_000) });
const impact = z.object({ proposalId: text(200), impactSummary: text(100_000) });
const checkpoint = z.object({ summary: text(4000), detail: z.unknown() });

/** Only present an actionable question when the pending step, model result and
 * advisory checkpoint agree. Never present feedback as proposal approval. */
export function worldAgentReview(
  run: Pick<AgentRun, "id" | "agentKey" | "status" | "approvalRequired" | "resultJson">,
  step: Pick<AgentStep, "id" | "agentRunId" | "name" | "status" | "humanFeedback" | "outputJson">,
) {
  if (run.status !== "WAITING_APPROVAL" || !run.approvalRequired || step.agentRunId !== run.id ||
      step.name !== "approval-checkpoint" || step.status !== "PENDING" || step.humanFeedback !== null) return null;
  return reviewContent(run, step);
}

function reviewContent(run: Pick<AgentRun, "agentKey" | "resultJson">, step: Pick<AgentStep, "id" | "outputJson">) {
  const output = z.object({ question: text(4000) }).safeParse(step.outputJson);
  const result = z.object({ approvalCheckpoint: checkpoint }).safeParse(run.resultJson);
  if (!output.success || !result.success || output.data.question !== result.data.approvalCheckpoint.summary) return null;
  const question = output.data.question;
  const detail = result.data.approvalCheckpoint.detail;
  if (run.agentKey === "proposal-drafting") {
    const proposal = z.object({ prompt: text(8000), proposalDraft: draft }).safeParse(run.resultJson);
    const copy = z.object({ proposalDraft: draft }).safeParse(detail);
    if (!proposal.success || !copy.success) return null;
    const { title, bodyMd } = proposal.data.proposalDraft;
    if (title !== copy.data.proposalDraft.title || bodyMd !== copy.data.proposalDraft.bodyMd) return null;
    return { question, review: `${title}\n\n${bodyMd}`, proposalId: null, stepId: step.id };
  }
  if (run.agentKey !== "constitution-update-trigger") return null;
  const proposal = impact.safeParse(run.resultJson);
  const copy = impact.safeParse(detail);
  if (!proposal.success || !copy.success || proposal.data.proposalId !== copy.data.proposalId ||
      proposal.data.impactSummary !== copy.data.impactSummary) return null;
  return { question, review: proposal.data.impactSummary, proposalId: proposal.data.proposalId, stepId: step.id };
}

export type RevisionSummary = {
  stepId: string; title: string; submittedAt: string; nextStepId?: string;
  status: "queued" | "working" | "retrying" | "failed" | "cancelled" | "ready" | "closed" | "unavailable";
};
type ReviewText = { question: string; review: string };
type Revision = RevisionSummary & {
  agentKey: string; feedback: string;
  original?: ReviewText; revised?: ReviewText;
};
const revisionPageSize = 6;

type Match = {
  position: number;
  inputId: string; agentKey: string; jobId: string | null; status: WorkflowJobStatus | null;
  attempts: number | null; childId: string | null; childStatus: string | null; childApproval: boolean | null;
};

// A replay has a new job id but the same immutable input and prior snapshot.
// Resolve each reply through its own job, never the newest draft by this agent.
function matches(db: Prisma.TransactionClient, workspaceId: string, userId: string, page: number, stepId?: string) {
  // Always keep the latest feedback paired with open questions. Read just
  // the requested older window plus one row per agent to detect another page.
  const end = page * revisionPageSize;
  return db.$queryRaw<Match[]>`
    WITH recent AS (
      SELECT f.id, f."priorRunSnapshotId", r."agentKey",
        ROW_NUMBER() OVER (PARTITION BY r."agentKey" ORDER BY f."createdAt" DESC, f.id DESC) AS position
      FROM "AgentFeedbackInput" f
      JOIN "AgentRun" r ON r.id = f."agentRunId" AND r."workspaceId" = f."workspaceId"
      WHERE f."workspaceId" = ${workspaceId} AND f."userId" = ${userId}
        AND (${stepId ?? null}::text IS NULL OR f."stepId" = ${stepId ?? null})
        AND r."agentKey" IN ('proposal-drafting','constitution-update-trigger')
        AND r.status = 'COMPLETED' AND NOT r."approvalRequired"
    ), jobs AS (
      SELECT DISTINCT ON (f.id) f.id AS "inputId", f.position, f."agentKey", j.id AS "jobId", j.status, j.attempts
      FROM recent f LEFT JOIN "WorkflowJob" j ON j."workspaceId" = ${workspaceId}
        AND j.type = 'agent.' || f."agentKey" AND j.payload->>'feedbackInputId' = f.id
        AND j.payload->>'priorRunSnapshotId' = f."priorRunSnapshotId"
      WHERE f.position <= ${revisionPageSize}
        OR f.position BETWEEN ${end - revisionPageSize + 1} AND ${end + 1}
      ORDER BY f.id, j."createdAt" DESC, j.id DESC
    )
    SELECT DISTINCT ON (j."agentKey", j.position) j.position::int AS position, j."inputId", j."agentKey", j."jobId", j.status, j.attempts,
      c.id AS "childId", c.status AS "childStatus", c."approvalRequired" AS "childApproval"
    FROM jobs j LEFT JOIN "AgentRun" c ON c."workspaceId" = ${workspaceId} AND c."agentKey" = j."agentKey"
      AND c."triggerRef" = j."jobId"
    ORDER BY j."agentKey", j.position, c."createdAt" DESC, c.id DESC`;
}

function progress(job: Match): RevisionSummary["status"] {
  switch (job.status) {
    case "PENDING": return job.attempts ? "retrying" : "queued";
    case "RUNNING": return "working";
    case "FAILED": return "failed";
    case "CANCELLED": return "cancelled";
    default: return "unavailable";
  }
}

// Runs, their checkpoints and feedback share source history. Admit each
// independently in one local snapshot. Only a successful collection contributes
// to the final provider replay and permission checks in release.finish().
export async function captureReviewPage(
  release: DigestReadRelease, rows: (AgentRun & { steps: AgentStep[] })[], feedback: AgentFeedbackInput[] = [],
) {
  invariant(rows.length <= 100 && feedback.length <= 100 && rows.every(row => row.steps.length <= 1),
    400, "INVALID_INPUT", "Expected one review page.");
  const { actor, workspaceId } = release;
  const page = await release.observeRead(() => collectWorkItemReadSnapshot(workspaceId, async tx => {
    const runIds = await readableArtifactIds(actor, workspaceId, "AgentRun", rows, tx);
    const runs = rows.filter(row => runIds.has(row.id));
    const candidates = runs.flatMap(run => run.steps);
    const stepIds = await readableArtifactIds(actor, workspaceId, "AgentStep", candidates, tx);
    const steps = candidates.filter(step => stepIds.has(step.id));
    const inputIds = feedback.length ? await readableArtifactIds(actor, workspaceId, "AgentFeedbackInput", feedback, tx) : null;
    const inputs = feedback.filter(input => inputIds?.has(input.id));
    const roots = await captureArtifactInputProof(actor, workspaceId, [
      ...runs.map(snapshot => ({ kind: "AgentRun" as const, id: snapshot.id, snapshot })),
      ...steps.map(snapshot => ({ kind: "AgentStep" as const, id: snapshot.id, snapshot })),
      ...inputs.map(snapshot => ({ kind: "AgentFeedbackInput" as const, id: snapshot.id, snapshot })),
    ], tx);
    return { runs, steps, inputs, roots };
  }));
  release.add(page.roots);
  return page;
}

export async function readRevisions(release: DigestReadRelease, keys: string[], userId: string, stepId?: string, page = 1) {
  const { workspaceId } = release;
  invariant(Number.isSafeInteger(page) && page >= 1 && page <= 100_000, 400, "INVALID_INPUT", "Invalid feedback page.");
  const jobs = await matches(prisma, workspaceId, userId, page, stepId);
  const eligible = jobs.filter(job => keys.includes(job.agentKey) && job.position <= page * revisionPageSize);
  if (!eligible.length) return;
  const feedback = await prisma.agentFeedbackInput.findMany({
    where: { workspaceId, userId, stepId, id: { in: eligible.map(job => job.inputId) } },
  });
  const rows = await prisma.agentRun.findMany({
    where: { workspaceId, agentKey: { in: keys }, id: { in: [
      ...feedback.map(f => f.agentRunId), ...eligible.flatMap(job => job.status === "COMPLETED" && job.childId ? [job.childId] : []),
    ] } },
    include: { steps: { where: { name: "approval-checkpoint" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 } },
  });
  const { runs, steps, inputs } = await captureReviewPage(release, rows, feedback);
  const reviews = new Map(steps.map(step => {
    const run = runs.find(r => r.id === step.agentRunId)!;
    return [run.id, { run, step, review: reviewContent(run, step) }];
  }));
  const ids = [...new Set([...reviews.values()].flatMap(r => r.review?.proposalId ? [r.review.proposalId] : []))];
  const proposals = ids.length ? (await release.captureSourcePage("Proposal", await prisma.proposal.findMany({
    where: { workspaceId, id: { in: ids }, archivedAt: null },
  }))).records : [];

  const items: Revision[] = [];
  const earlier: Revision[] = [];
  for (const job of eligible) {
    const input = inputs.find(f => f.id === job.inputId);
    const parent = input && reviews.get(input.agentRunId);
    if (!input || !parent?.review || parent.run.agentKey !== job.agentKey || parent.run.status !== "COMPLETED" ||
        parent.run.approvalRequired || parent.step.id !== input.stepId || parent.step.status !== "COMPLETED" ||
        parent.step.humanFeedback !== input.content) continue;
    const proposal = proposals.find(p => p.id === parent.review?.proposalId);
    if (parent.review.proposalId && !proposal) continue;
    const item: Revision = {
      agentKey: job.agentKey, stepId: input.stepId, feedback: input.content, submittedAt: input.createdAt.toISOString(),
      title: (proposal?.title ?? parent.review.review).split("\n", 1)[0].slice(0, 110), status: progress(job),
    };
    // Only the author's pinned receipt needs full text. Keep the model inputs
    // and all other result fields out of the response.
    if (stepId === input.stepId) {
      item.original = { question: parent.review.question, review: parent.review.review };
    }
    const child = job.childId && reviews.get(job.childId);
    if (job.status === "COMPLETED" && child && child.run.triggerRef === job.jobId && child.run.agentKey === job.agentKey &&
        child.review?.proposalId === parent.review.proposalId) {
      const pending = worldAgentReview(child.run, child.step);
      if (pending) {
        if (item.original) item.revised = { question: pending.question, review: pending.review };
        item.status = "ready";
        item.nextStepId = child.step.id;
      } else if (child.run.status === "COMPLETED" && !child.run.approvalRequired &&
          child.step.status === "COMPLETED" && child.step.humanFeedback !== null) {
        item.status = "closed";
      }
    }
    if (job.position <= revisionPageSize) items.push(item);
    else earlier.push(item);
  }
  return {
    items, earlier,
    more: new Set(jobs.filter(job => job.position > page * revisionPageSize).map(job => job.agentKey)),
    async validate(tx: Prisma.TransactionClient) {
      const latest = await matches(tx, workspaceId, userId, page, stepId);
      invariant(JSON.stringify(latest) === JSON.stringify(jobs), 409, "SOURCE_CHANGED", "Revision changed during review.");
    },
  };
}
