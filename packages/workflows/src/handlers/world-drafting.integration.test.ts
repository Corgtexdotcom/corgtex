import { randomUUID } from "node:crypto";
import { afterAll, expect, it, vi } from "vitest";
import { prisma } from "@corgtex/shared";
import { commandWorldAgent, readWorldAgents } from "../../../domain/src/world-agents";
import { seedCommitmentOrganizations } from "../../../domain/src/testing/commitment-fixtures";
import { seedWorldAgents } from "../../../../scripts/world-agents";
import { runAgentWorkflowJob } from "./agent-dispatch";

// The model gateway is selected at module initialization, before a test
// callback runs. Never let this integration test pick up a live provider.
vi.hoisted(() => {
  vi.stubEnv("MODEL_PROVIDER", "fake");
  vi.stubEnv("MODEL_API_KEY", undefined);
});
afterAll(() => vi.unstubAllEnvs());

it.each(["ask", "revise"])("keeps a new team's %s request reviewable without indexed knowledge", async mode => {
  vi.stubEnv("CORGTEX_WORLD", "1");
  vi.stubEnv("AGENT_KILL_SWITCH", "false");
  const [{ workspaceId, admin }] = await seedCommitmentOrganizations(["startup"]);
  await prisma.workspace.update({ where: { id: workspaceId }, data: { plan: "PAYG_AI" } });
  const circle = await prisma.circle.findFirstOrThrow({ where: { workspaceId } });
  const { agentId, stepId, runId } = await seedWorldAgents(admin.actor, workspaceId, [circle.id]);
  expect(await prisma.knowledgeChunk.count({ where: { workspaceId } })).toBe(0);
  const { jobId } = await commandWorldAgent(admin.actor, workspaceId, mode === "ask"
    ? { kind: "AGENT_ASK", agentId, text: "Draft a process for late client reviews." }
    : { kind: "AGENT_REPLY", agentId, stepId, runId, text: "Include a review after one week." });
  const worker = randomUUID();
  const job = await prisma.workflowJob.update({
    where: { id: jobId, workspaceId, status: "PENDING" },
    data: { status: "RUNNING", lockedAt: new Date(), lockedBy: worker, attempts: { increment: 1 } },
  });
  const result = await runAgentWorkflowJob(job, worker);
  expect(result).toMatchObject({ status: "WAITING_APPROVAL" });
  await prisma.workflowJob.update({ where: { id: jobId }, data: { status: "COMPLETED", completedAt: new Date() } });
  const draft = await prisma.agentRun.findFirstOrThrow({ where: { workspaceId, triggerRef: jobId } });
  expect(draft.resultJson).toMatchObject({ citations: [] });
  const { agents } = await readWorldAgents(admin.actor, workspaceId, [circle.id]);
  expect(agents.find(agent => agent.id === agentId)).toMatchObject({ runId: draft.id, canReply: true });
  expect(await prisma.proposal.count({ where: { workspaceId } })).toBe(0);
});
